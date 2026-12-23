import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { run } from "./cli.js";
import { showPipelineRun } from "./model-run.js";

/**
 * An instance that goes away for a moment, or for good, while a command follows a run or changes
 * something (#1025), and a flow run read by the ID the list gave (#1026).
 */

const ID = "01a29f50-eb88-77f1-b850-7f27b60b58f9";
let close = () => {};
afterEach(() => close());

/** A small instance: `reply` answers what is under the workspace. */
async function instance(reply: (path: string, response: ServerResponse) => void) {
  const server = createServer((request, response) => {
    const path = (request.url ?? "").replace("/api/v1", "");
    const json = (body: unknown) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(body));
    };
    if (path.startsWith("/tenants?"))
      return json({ items: [{ id: "t", slug: "acme" }], nextCursor: null });
    if (path === "/tenants/t/workspaces")
      return json({ items: [{ id: "w", slug: "dev", type: "dev" }] });
    if (path === "/tenants/t/stream") {
      response.statusCode = 503;
      return json({});
    }
    reply(path.replace("/tenants/t/workspaces/w", ""), response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  close = () => {
    server.closeAllConnections();
    server.close();
  };
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
/** The CLI. Waiting for an answer takes no time here. */
async function volvel(url: string, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run([...args, "--tenant", "acme", "--workspace", "dev"], {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    env: { VOLVEL_URL: url, VOLVEL_TOKEN: "k", XDG_CONFIG_HOME: "/nonexistent" },
    sleep: async () => {},
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
const send = (response: ServerResponse, status: number, body: unknown) => {
  response.statusCode = status;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
};
const at = "2026-12-22T00:00:00.000Z";
const flowRun = {
  id: ID,
  flow: "billing/chase",
  status: "succeeded",
  state: "succeeded",
  output: null,
  error: null,
  trigger: { type: "manual" },
  createdAt: at,
  steps: [],
};

// `volvel runs`: "List recent runs, or show one with its logs." It lists flow runs by their ID.
test("runs shows a run whose ID it listed, a flow run too", async () => {
  const url = await instance((path, response) => {
    if (path.startsWith("/runs?")) return send(response, 200, { items: [] });
    if (path.startsWith("/flow-runs?")) return send(response, 200, { items: [flowRun] });
    if (path === `/flow-runs/${ID}`) return send(response, 200, flowRun);
    send(response, 404, { status: 404, code: "not_found", detail: "The run was not found." });
  });
  const listed = await volvel(url, "runs");
  expect(listed.out).toContain(ID);
  const shown = await volvel(url, "runs", ID);
  expect(shown).toMatchObject({ code: 0, err: "" });
});

const step = (over: Record<string, unknown>) => ({
  node: "send",
  item: "",
  status: "succeeded",
  state: "succeeded",
  error: null,
  runId: null,
  childFlowRunId: null,
  startedAt: at,
  finishedAt: "2026-12-22T00:00:02.000Z",
  ...over,
});
test("runs <flow run id> shows how it ended and its steps, and --json gives them", async () => {
  const failed = {
    ...flowRun,
    status: "failed",
    state: "failed",
    input: { month: 3 },
    error: { message: "The step failed." },
    steps: [step({ node: "start" }), step({ state: "failed", error: { message: "No address" } })],
  };
  const url = await instance((path, response) =>
    path === `/flow-runs/${ID}`
      ? send(response, 200, failed)
      : send(response, 404, { code: "not_found", detail: "The run was not found." }),
  );
  const shown = await volvel(url, "runs", ID);
  expect(shown.out.split("\n")).toEqual([
    "billing/chase (flow): failed",
    "Started by manual at 2026-12-22 00:00:00",
    'Input:  {"month":3}',
    "Error:  The step failed.",
    "  ✓ start succeeded 2.0 s",
    "  ✗ send failed: No address",
    `To read its steps' logs: volvel logs ${ID} --tenant acme --workspace dev`,
  ]);
  expect(JSON.parse((await volvel(url, "runs", ID, "--json")).out)).toEqual({ flowRun: failed });
});
test("runs <id> of nothing says the run was not found", async () => {
  const url = await instance((_path, response) =>
    send(response, 404, { code: "not_found", detail: "The run was not found." }),
  );
  expect(await volvel(url, "runs", ID)).toMatchObject({
    code: 1,
    err: "Could not read the run. The run was not found.",
  });
});

/** A script run that succeeds, whose instance is away for one of the looks at it. */
const interrupted = (away: (response: ServerResponse) => void) => {
  let looks = 0;
  return instance((path, response) => {
    if (path.startsWith(`/runs/${ID}/logs`)) return send(response, 200, { items: [] });
    looks += 1;
    if (looks === 3) return away(response);
    const status = looks > 3 ? "succeeded" : "running";
    send(response, 200, {
      id: ID,
      status,
      startedAt: at,
      finishedAt: at,
      createdAt: at,
      output: 1,
      error: null,
    });
  });
};
// "With `-f` it follows to the end"; "Exits 0 when it succeeded, 1 failed".
test("logs -f goes on after a dropped connection", async () => {
  const url = await interrupted((response) => void response.destroy());
  expect(await volvel(url, "logs", ID, "-f")).toMatchObject({ code: 0, err: "" });
}, 20_000);
test("logs -f goes on after a proxy's 502 page", async () => {
  const url = await interrupted((response) => {
    response.statusCode = 502;
    response.end("<html>Bad gateway</html>");
  });
  expect(await volvel(url, "logs", ID, "-f")).toMatchObject({ code: 0, err: "" });
}, 20_000);
test("control: logs -f follows to the end with no interruption", async () => {
  const url = await interrupted((response) =>
    send(response, 200, { id: ID, status: "running", createdAt: at, error: null }),
  );
  expect(await volvel(url, "logs", ID, "-f")).toMatchObject({ code: 0, err: "" });
}, 20_000);

const AGAIN = `volvel logs ${ID} -f --tenant acme --workspace dev`;
const badGateway = (response: ServerResponse) => {
  response.statusCode = 502;
  response.end("<html>Bad gateway</html>");
};

test("logs -f goes on after the instance's own 503", async () => {
  const url = await interrupted((response) =>
    send(response, 503, { code: "unavailable", detail: "The database does not answer." }),
  );
  expect(await volvel(url, "logs", ID, "-f")).toMatchObject({ code: 0, err: "" });
}, 20_000);

test("logs -f says once that it tries again, then stops with 6 and the command to follow again", async () => {
  let looks = 0;
  const url = await instance((path, response) => {
    if (path.startsWith(`/runs/${ID}/logs`)) return send(response, 200, { items: [] });
    looks += 1;
    if (looks > 2) return badGateway(response);
    send(response, 200, { id: ID, status: "running", createdAt: at, error: null });
  });
  const { code, err } = await volvel(url, "logs", ID, "-f");
  expect(code).toBe(6);
  expect(err.match(/Trying again/g)).toHaveLength(1);
  expect(err).toContain(
    "for 2 minutes, so this command stopped following. This does not stop the run.",
  );
  expect(err).toContain(AGAIN);
}, 20_000);

test("logs -f does not try a refusal again, and does not end as a failed run", async () => {
  for (const status of [401, 403, 404]) {
    let looks = 0;
    const url = await instance((path, response) => {
      if (path.startsWith(`/runs/${ID}/logs`)) return send(response, 200, { items: [] });
      looks += 1;
      if (looks > 2) return send(response, status, { code: "no", detail: "Refused." });
      send(response, 200, { id: ID, status: "running", createdAt: at, error: null });
    });
    const { code, err } = await volvel(url, "logs", ID, "-f");
    expect(code, String(status)).toBe(6);
    expect(err).toContain(AGAIN);
    expect(looks).toBe(3);
    close();
  }
}, 30_000);

test("Ctrl+C while the instance is away stops the command", async () => {
  let looks = 0;
  const url = await instance((path, response) => {
    if (path.startsWith(`/runs/${ID}/logs`)) return send(response, 200, { items: [] });
    looks += 1;
    if (looks === 5) process.emit("SIGINT");
    if (looks > 2) return badGateway(response);
    send(response, 200, { id: ID, status: "running", createdAt: at, error: null });
  });
  const { code, err } = await volvel(url, "logs", ID, "-f");
  expect(code).toBe(130);
  expect(err).toContain(`The run goes on: ${AGAIN} to follow it again.`);
}, 20_000);

/** A pipeline run that succeeds at its fourth look; `away` answers from the third to `until`. */
const pipeline = (until: number, away: (response: ServerResponse) => void) => {
  let looks = 0;
  return instance((path, response) => {
    if (path === "/models/run")
      return send(response, 201, { pipelineRun: { id: ID, status: "running", models: ["a"] } });
    if (path !== `/pipeline-runs/${ID}`) return send(response, 404, { code: "not_found" });
    looks += 1;
    if (looks >= 3 && looks <= until) return away(response);
    send(response, 200, {
      pipelineRun: {
        id: ID,
        status: looks > 3 ? "succeeded" : "running",
        model: "a",
        models: ["a"],
      },
      modelRuns: [],
    });
  });
};
test("run <model> goes on after a dropped connection and after a 502", async () => {
  for (const away of [(response: ServerResponse) => void response.destroy(), badGateway]) {
    const url = await pipeline(3, away);
    expect(await volvel(url, "run", "a")).toMatchObject({ code: 0, err: "" });
    close();
  }
});
test("run <model> that loses the instance exits 6, and logs -f follows that run", async () => {
  const lost = await volvel(await pipeline(1000, badGateway), "run", "a");
  expect(lost).toMatchObject({ code: 6, err: expect.stringContaining(AGAIN) });
  close();
  const followed = await volvel(await pipeline(0, badGateway), "logs", ID, "-f");
  expect(followed).toMatchObject({ code: 0, out: "Succeeded.", err: "" });
});

/** A run canceled as its last model saved its rows: it ends as succeeded at the fourth look. */
const canceledLate = (away?: (response: ServerResponse) => void) => {
  let looks = 0;
  return instance((path, response) => {
    if (path === "/models/run")
      return send(response, 201, { pipelineRun: { id: ID, status: "running", models: ["a"] } });
    if (path !== `/pipeline-runs/${ID}`) return send(response, 404, { code: "not_found" });
    looks += 1;
    if (looks === 3 && away) return away(response);
    const ended = looks > 3;
    send(response, 200, {
      pipelineRun: {
        id: ID,
        status: ended ? "succeeded" : "cancelled",
        finishedAt: ended ? at : null,
        model: "a",
        models: ["a"],
        error: ended ? "The cancel came too late." : null,
      },
      modelRuns: [{ id: "m", path: "a", status: ended ? "succeeded" : "running", tests: [] }],
    });
  });
};
test("a canceled run whose last model still succeeds is followed to its real end, also over a lost connection", async () => {
  for (const away of [undefined, (response: ServerResponse) => void response.destroy()]) {
    for (const command of [
      ["run", "a"],
      ["run", "a", "--from", "2026-12-01", "--until", "2026-12-02"],
      ["logs", ID, "-f"],
    ]) {
      const { code, out, err } = await volvel(await canceledLate(away), ...command);
      expect({ code, err }, command.join(" ")).toEqual({ code: 0, err: "" });
      expect(out).toMatch(/Succeeded\.$/);
      expect(out).not.toContain("Canceled.");
      close();
    }
  }
});
test("a canceled run whose models go on is shown as one that has not ended", async () => {
  const { code, out } = await volvel(await canceledLate(), "logs", ID);
  expect(code).toBe(0);
  expect(out).toContain("canceled. Not all of its models have ended yet.");
  // The same as JSON: the state it gives is that of a run that goes on.
  const url = await canceledLate();
  const shown = (json: boolean) =>
    showPipelineRun({ url, token: "k" }, "/tenants/t/workspaces/w", ID, json, {
      out: () => {},
      err: () => {},
      env: {},
    });
  expect([await shown(true), await shown(false)]).toEqual(["running", "running"]);
});

/** Takes requests that change something, counts them, and answers them with `away`. */
async function counted(away: (response: ServerResponse) => void) {
  const sent: string[] = [];
  const url = await instance((path, response) => {
    if (response.req.method === "POST" && path !== "/bundles") {
      sent.push(path);
      return away(response);
    }
    if (path === "/bundles") {
      return response.req.method === "POST"
        ? send(response, 201, { id: "b2", version: 2 })
        : send(response, 200, { items: [{ id: "b1", version: 1, active: false }] });
    }
    send(response, 200, { files: [] });
  });
  return { url, sent };
}
const acme = fileURLToPath(new URL("../../../examples/acme", import.meta.url));
test("a change that gets no answer is sent once, exits 6 and says how to look", async () => {
  for (const [args, path, look] of [
    [["deploy", "--dir", acme], "/deployments", "run the same command with --preview"],
    [["rollback", "1"], "/deployments", "Versions list"],
    [["run", "a"], "/models/run", "Runs page"],
  ] as const) {
    for (const away of [(response: ServerResponse) => void response.destroy(), badGateway]) {
      const { url, sent } = await counted(away);
      const { code, err } = await volvel(url, ...args);
      expect(code, err).toBe(6);
      expect(err).toContain("does not know whether the instance did what it asked");
      expect(err).toContain(look);
      expect(sent).toEqual([path]);
      close();
    }
  }
}, 60_000);
test("a change the instance itself refuses is a refusal", async () => {
  const { url } = await counted((response) =>
    send(response, 503, { code: "read_only", detail: "The database takes no writes." }),
  );
  expect(await volvel(url, "rollback", "1")).toMatchObject({
    code: 1,
    err: expect.stringContaining("The database takes no writes."),
  });
});

test("sources read goes on after a 502; when no worker answers it exits 6 and says how to look", async () => {
  for (const readAt of ["2099-01-01T00:00:00.000Z", at]) {
    let looks = 0;
    const url = await instance((path, response) => {
      if (response.req.method === "POST") return send(response, 202, {});
      looks += 1;
      if (looks === 1) return badGateway(response);
      if (path.startsWith("/data-source-reads/")) return send(response, 200, { reading: null });
      send(response, 200, {
        source: "old",
        bound: true,
        readEveryHours: 6,
        findings: [],
        tables: [{ name: "v", readAt, here: true, columns: [], copiedBy: [], versions: [] }],
      });
    });
    const { code, err } = await volvel(url, "sources", "read", "old");
    if (readAt === at) {
      expect(code).toBe(6);
      expect(err).toContain("volvel sources old --tenant acme --workspace dev");
    } else expect({ code, err }).toEqual({ code: 0, err: "" });
    close();
  }
});
test("sources test is sent again after a 502, for it changes nothing", async () => {
  let tests = 0;
  const url = await instance((path, response) => {
    if (path.startsWith("/data-source-bindings"))
      return send(response, 200, { items: [{ path: "old", bound: true, reach: "instance" }] });
    tests += 1;
    if (tests === 1) return badGateway(response);
    send(response, 200, { ok: true, problem: null, latencyMs: 4, checkedAt: at });
  });
  expect(await volvel(url, "sources", "test", "old")).toMatchObject({ code: 0, err: "" });
});
