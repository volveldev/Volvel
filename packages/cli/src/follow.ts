/**
 * Following a run from a terminal: its log lines as they are written, and for
 * a flow run each step as it goes. The instance's event stream says when to
 * look again; without it, the CLI looks every two seconds. A look that is not
 * answered says nothing about the run, so it is tried again (patience.ts).
 */

import { trimTrailingSlashes } from "@volvel/markup/slashes";
import type { ApiReply, Io, Settings } from "./cli.js";
import { clock, refusal, request } from "./cli.js";
import { CliError, Stopped, Unfinished } from "./errors.js";
import { patientRequest } from "./patience.js";

/** How often to look without the stream, and at the latest with it. */
const POLL_MS = 2000;
const QUIET_MS = 15_000;

export interface StreamEvent {
  event: string;
  data: string;
}

/**
 * Server-sent events, read from text as it arrives: lines until a blank one
 * make an event. Comments and `retry` are skipped; an event may arrive split
 * over any number of chunks.
 */
export class SseParser {
  #buffer = "";
  #event = "message";
  #data: string[] = [];

  push(chunk: string): StreamEvent[] {
    this.#buffer += chunk;
    const events: StreamEvent[] = [];
    for (;;) {
      const end = this.#buffer.search(/\r?\n/);
      if (end < 0) break;
      const line = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end + (this.#buffer[end] === "\r" ? 2 : 1));
      if (line === "") {
        if (this.#data.length > 0) events.push({ event: this.#event, data: this.#data.join("\n") });
        this.#event = "message";
        this.#data = [];
        continue;
      }
      if (line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "event") this.#event = value;
      else if (field === "data") this.#data.push(value);
    }
    return events;
  }
}

/** Something to wait on that an event can cut short. */
class Wake {
  #resolve: (() => void) | undefined;
  #pending = false;
  poke() {
    if (this.#resolve) this.#resolve();
    else this.#pending = true;
  }
  wait(ms: number, signal: AbortSignal): Promise<void> {
    if (this.#pending || signal.aborted) {
      this.#pending = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        this.#resolve = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
      this.#resolve = done;
    });
  }
}

/**
 * Reads the tenant's event stream until `signal` aborts, calling `onEvent`
 * for each run event. Resolves false at once when the instance refuses it,
 * and when it drops: the caller looks on its own then.
 */
async function readStream(
  settings: Settings,
  tenantId: string,
  onEvent: (event: { k?: string; id?: string; flow?: string }) => void,
  signal: AbortSignal,
  onOpen: () => void,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(
      `${trimTrailingSlashes(settings.url)}/api/v1/tenants/${tenantId}/stream`,
      {
        headers: {
          authorization: `Bearer ${settings.token}`,
          accept: "text/event-stream",
          "x-volvel-client": "cli",
        },
        signal,
      },
    );
  } catch {
    return;
  }
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  onOpen();
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      for (const event of parser.push(decoder.decode(value, { stream: true }))) {
        if (event.event === "snapshot" || event.event === "ready") {
          onEvent({ k: event.event });
          continue;
        }
        try {
          onEvent(JSON.parse(event.data));
        } catch {
          // Not an event of a run.
        }
      }
    }
  } catch {
    // Aborted, or the connection dropped.
  } finally {
    reader.releaseLock();
  }
}

interface LogLine {
  seq: number;
  time: string;
  level: string;
  message: string;
  fields: Record<string, unknown>;
}

interface StepRow {
  node: string;
  item: string;
  status: string;
  state: string;
  error: { message: string } | null;
  runId: string | null;
  childFlowRunId: string | null;
  startedAt: string;
  finishedAt: string | null;
}

/** How a run ended, as the process says it. */
export const EXIT = { succeeded: 0, failed: 1, cancelled: 3, canceled: 3 } as const;

export interface Followed {
  kind: "script" | "flow";
  status: string;
  output: unknown;
  error: { message: string } | null;
  exitCode: number;
}

/** The command that follows a run, a flow run or a pipeline run to its end. */
export const followCommand = (
  id: string,
  target: { tenant?: string | undefined; workspace?: string | undefined },
) => `volvel logs ${id} -f --tenant ${target.tenant} --workspace ${target.workspace}`;

/** Said when following ends before the run does. The run can have ended since: nobody looked. */
export const goesOn = (again: string) => `This does not stop the run. To follow it again: ${again}`;

/** The ID is neither a script run's nor a flow run's. */
export class NoSuchRun extends CliError {}

/** Stops following on Ctrl+C, leaving the run to go on. */
export function interruptible(): { signal: AbortSignal; done: () => void } {
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  process.once("SIGINT", onSignal);
  return { signal: stop.signal, done: () => process.off("SIGINT", onSignal) };
}

/** Reads what is followed, again and again while there is no answer. */
export const lookPatiently = (
  settings: Settings,
  io: Io,
  { again, signal }: { again: string; signal?: AbortSignal | undefined },
) =>
  patientRequest(settings, io, {
    signal,
    stopped: () => new Stopped(again),
    gaveUp: (happened, long) =>
      new Unfinished(
        `${happened} for ${long}, so this command stopped following. ${goesOn(again)}`,
      ),
  });

const ENDED = new Set(["succeeded", "failed", "cancelled", "canceled"]);
const took = (from: string, to: string | null) => {
  if (!to) return "";
  const ms = Date.parse(to) - Date.parse(from);
  return ms < 1000 ? ` ${ms} ms` : ` ${(ms / 1000).toFixed(1)} s`;
};

/**
 * Prints a run's logs, and with `follow` keeps printing them until it ends.
 * For a flow run: each step as it changes, its script run's logs prefixed
 * with the step's name, and a flow it starts the same way.
 */
export async function followRun(
  settings: Settings,
  where: { base: string; tenantId: string },
  id: string,
  io: Io,
  options: {
    follow: boolean;
    signal?: AbortSignal;
    quiet?: boolean;
    /** The command that follows this run again, said when following ends before the run. */
    again: string;
    /** This command started the run: it goes on even when it cannot be read once. */
    started?: boolean;
  },
): Promise<Followed> {
  const look = lookPatiently(settings, io, options);
  const get = (path: string) =>
    options.follow
      ? look(`${where.base}${path}`)
      : request(settings.url, `${where.base}${path}`, settings.token);
  /** The instance refused to show it. Once the run is known, that is not how the run ended. */
  const refused = (reply: ApiReply, doing: string, known = options.follow) => {
    const said = refusal(reply, doing);
    return known ? new Unfinished(`${said.message}\n${goesOn(options.again)}`) : said;
  };
  const first = await get(`/runs/${id}`);
  let kind: "script" | "flow";
  if (first.status === 200) kind = "script";
  else if (first.status === 404) {
    const flow = await get(`/flow-runs/${id}`);
    if (flow.status !== 200) {
      if (flow.status === 404 && !options.started)
        throw new NoSuchRun(`There is no run or flow run ${id} in that workspace.`);
      throw refused(flow, "read the flow run", options.started === true);
    }
    kind = "flow";
  } else throw refused(first, "read the run", options.started === true);

  const stop = new AbortController();
  options.signal?.addEventListener("abort", () => stop.abort(), { once: true });
  const wake = new Wake();
  /** The runs and flow runs being followed: an event about one of them is a reason to look. */
  const watched = new Set<string>([id]);
  let streaming = false;
  const stream = options.follow
    ? readStream(
        settings,
        where.tenantId,
        (event) => {
          if (
            event.k === "snapshot" ||
            event.k === "ready" ||
            (event.id !== undefined && watched.has(event.id)) ||
            (event.flow !== undefined && watched.has(event.flow))
          )
            wake.poke();
        },
        stop.signal,
        () => {
          streaming = true;
        },
      ).finally(() => {
        streaming = false;
      })
    : Promise.resolve();

  /** Waits until there is a reason to look again. */
  const news = async () => {
    await wake.wait(streaming ? QUIET_MS : POLL_MS, stop.signal);
    if (stop.signal.aborted) throw new Stopped(options.again);
  };

  const seq = new Map<string, number>();
  /** Prints the lines a run has that were not printed yet. */
  const drain = async (runId: string, prefix: string) => {
    for (;;) {
      const after = seq.get(runId);
      const page: ApiReply = await get(
        `/runs/${runId}/logs?limit=1000${after !== undefined ? `&after=${after}` : ""}`,
      );
      if (page.status !== 200) return;
      const items = (page.body.items ?? []) as LogLine[];
      for (const line of items) {
        const fields =
          Object.keys(line.fields ?? {}).length > 0 ? ` ${JSON.stringify(line.fields)}` : "";
        io.out(`${prefix}${clock(line.time)} ${line.level.padEnd(5)} ${line.message}${fields}`);
        seq.set(runId, line.seq);
      }
      if (items.length < 1000) return;
    }
  };

  try {
    if (kind === "script") {
      for (;;) {
        await drain(id, "");
        const seen = await get(`/runs/${id}`);
        if (seen.status !== 200) throw refused(seen, "read the run");
        const run = seen.body;
        if (ENDED.has(run.status) || !options.follow) {
          await drain(id, "");
          const ended = ENDED.has(run.status);
          if (!options.quiet) {
            io.out(
              run.status === "succeeded"
                ? `Succeeded${took(run.startedAt ?? run.createdAt, run.finishedAt).replace(/^ /, " in ")}.`
                : run.error
                  ? `${capital(run.status)}: ${run.error.message}`
                  : ended
                    ? `${capital(run.status)}.`
                    : `${capital(run.status)}. Add -f to follow it.`,
            );
          }
          return {
            kind,
            status: run.status,
            output: run.output ?? null,
            error: run.error ?? null,
            exitCode: ended ? (EXIT[run.status as keyof typeof EXIT] ?? 1) : 0,
          };
        }
        await news();
      }
    }

    /** What each step was last seen as, by flow run and node: a change is printed once. */
    const seen = new Map<string, string>();
    const prefixes = new Map<string, string>([[id, ""]]);
    for (;;) {
      let root:
        | { status: string; state: string; output: unknown; error: { message: string } | null }
        | undefined;
      for (const [flowRunId, prefix] of [...prefixes]) {
        const reply = await get(`/flow-runs/${flowRunId}`);
        if (reply.status !== 200) {
          if (flowRunId === id) throw refused(reply, "read the flow run");
          // A flow it starts that this key may not read.
          continue;
        }
        const flowRun = reply.body as {
          status: string;
          state: string;
          output: unknown;
          error: { message: string } | null;
          steps: StepRow[];
        };
        if (flowRunId === id) root = flowRun;
        // A foreach's items each run the script: their lines come under the step, by item.
        for (const item of flowRun.steps.filter((one) => one.item !== "" && one.runId)) {
          watched.add(item.runId as string);
          await drain(item.runId as string, `[${prefix}${item.node} #${item.item}] `);
        }
        for (const step of flowRun.steps.filter((one) => one.item === "")) {
          const key = `${flowRunId}:${step.node}`;
          const label = `${prefix}${step.node}`;
          if (step.runId && !watched.has(step.runId)) watched.add(step.runId);
          if (step.childFlowRunId && !prefixes.has(step.childFlowRunId)) {
            prefixes.set(step.childFlowRunId, `${label} › `);
            watched.add(step.childFlowRunId);
          }
          if (step.runId) await drain(step.runId, `[${label}] `);
          if (seen.get(key) !== step.state) {
            seen.set(key, step.state);
            io.out(stepLine(label, step));
          }
        }
      }
      if (!root) throw new CliError(`The flow run ${id} could not be read.`);
      if (ENDED.has(root.status) || !options.follow) {
        const ended = ENDED.has(root.status);
        if (!options.quiet) {
          io.out(
            root.status === "succeeded"
              ? "The flow run succeeded."
              : root.error
                ? `The flow run ${root.status}: ${root.error.message}`
                : `The flow run is ${root.state.replace("_", " ")}.${ended ? "" : " Add -f to follow it."}`,
          );
        }
        return {
          kind,
          status: root.status,
          output: root.output ?? null,
          error: root.error,
          exitCode: ended ? (EXIT[root.status as keyof typeof EXIT] ?? 1) : 0,
        };
      }
      await news();
    }
  } finally {
    stop.abort();
    await stream;
  }
}

/** A flow run, as the instance gives it. */
export interface FlowRun {
  flow: string;
  status: string;
  state: string;
  trigger: { type: string };
  createdAt: string;
  input?: unknown;
  output?: unknown;
  error: { message: string } | null;
  steps: StepRow[];
}

/** `runs <id>` for a flow run: how it stands, and each step. Its steps' logs are in `logs <id>`. */
export function flowRunLines(run: FlowRun, follow: string): string[] {
  return [
    `${run.flow} (flow): ${run.state.replace("_", " ")}`,
    `Started by ${run.trigger.type} at ${clock(run.createdAt)}`,
    ...(run.input === undefined ? [] : [`Input:  ${JSON.stringify(run.input)}`]),
    ...(run.status === "succeeded" ? [`Output: ${JSON.stringify(run.output ?? null)}`] : []),
    ...(run.error ? [`Error:  ${run.error.message}`] : []),
    ...run.steps.map(
      (step) => `  ${stepLine(step.item === "" ? step.node : `${step.node} #${step.item}`, step)}`,
    ),
    ENDED.has(run.status)
      ? `To read its steps' logs: ${follow.replace(" -f ", " ")}`
      : `To follow it: ${follow}`,
  ];
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function stepLine(label: string, step: StepRow): string {
  switch (step.state) {
    case "running":
    case "queued":
      return `▸ ${label} ${step.state}`;
    case "succeeded":
      return `✓ ${label} succeeded${took(step.startedAt, step.finishedAt)}`;
    case "failed":
      return `✗ ${label} failed${step.error ? `: ${step.error.message}` : ""}`;
    case "skipped":
      return `- ${label} skipped`;
    case "waiting_approval":
      return `… ${label} waits for an approval`;
    case "waiting_time":
      return `… ${label} waits`;
    default:
      return `  ${label} ${step.state.replace("_", " ")}`;
  }
}
