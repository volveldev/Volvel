import type { Readable } from "node:stream";
import type {
  FastifyPluginAsyncTypebox,
  TypeBoxTypeProvider,
} from "@fastify/type-provider-typebox";
import { isId } from "@volvel/db";
import { Type } from "typebox";
import {
  abortLanding,
  commitLanding,
  LANDING_LIMITS,
  type LandingHolder,
  openLanding,
  openSession,
  takeChunk,
  toLanding,
} from "../kernel/data/landing.js";
import { badRequest, forbiddenBecause } from "../kernel/errors.js";
import { redactText } from "../kernel/execution/redact.js";
import { activeRun, type WorkerScope } from "../kernel/execution/runs.js";
import { servedValues, taskValues } from "../kernel/execution/served.js";
import { heldTask } from "../kernel/execution/tasks.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { Id, NoContent } from "./shared.js";

const Landing = Type.Object({
  session: Id,
  status: Type.String({
    description:
      "`open` takes rows. Anything else answers an opening when an earlier attempt committed the run's rows: there is nothing to land.",
  }),
  columns: Type.Array(
    Type.Object({
      name: Type.String({ description: "The column's name: the CSV header's, in this order." }),
      type: Type.String({ description: "Its Postgres type, as Postgres writes it." }),
    }),
  ),
  chunks: Type.Integer({ description: "Chunks taken so far." }),
  rows: Type.Integer({ description: "Rows taken so far." }),
  limits: Type.Object({
    rows: Type.Integer({ description: "The most rows the session may take (MODEL_ROWS_MOST)." }),
    megabytes: Type.Integer({
      description: "The most CSV it may take, before compression (LANDING_SESSION_MB_MOST).",
    }),
    chunkRows: Type.Integer({ description: "The most rows to put in one chunk." }),
    chunkBytes: Type.Integer({ description: "The most bytes of CSV to put in one chunk." }),
    inFlight: Type.Integer({ description: "Chunks to send at once, at most." }),
  }),
});

const JobParams = Type.Object({ id: Id });
const SessionParams = Type.Object({ id: Id, session: Id });
const ChunkParams = Type.Object({
  id: Id,
  session: Id,
  sequence: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
});
const RunAttempt = Type.Object({ attempt: Type.Integer({ minimum: 1 }) });
const NoQuery = Type.Object({});
/**
 * What is kept of the reason a session is dropped, in characters, and what a worker may send of
 * it: twice that. The reason is masked whole and then cut, so a value written across the cut is
 * masked whole. A worker older than 0.14.0 sends no more than is kept.
 */
const KEPT_REASON = 2000;
const SENT_REASON = 2 * KEPT_REASON;
const keptReason = (reason: string, known: Parameters<typeof redactText>[1]) =>
  redactText(reason, known).slice(0, KEPT_REASON);

/** The attempt that lands rows, the model run it is the work of, and what it was given. */
interface Held {
  tenantId: string;
  workspaceId: string;
  modelRunId: string;
  holder: LandingHolder;
  /** What the job was given, masked in what it says. */
  known: () => Promise<Parameters<typeof redactText>[1]>;
}

/**
 * The landing routes (decision 0016 §8), under the job a worker holds for a model run: a run
 * (a code model's, decision 0017), whose `model_run_id` names it, with its attempt in the query;
 * or a task (an extract's, decision 0018), whose subject is the model run.
 */
export function landingRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    const config = { access: access.worker };
    const { db } = kernel;

    async function heldRun(worker: WorkerScope, id: string, attempt?: number): Promise<Held> {
      const run = await activeRun(db, worker, id, attempt ?? 0);
      if (!run.model_run_id) {
        throw forbiddenBecause(
          "This run is not the work of a model run, so it has no rows to land.",
        );
      }
      return {
        tenantId: run.tenant_id,
        workspaceId: run.workspace_id,
        modelRunId: run.model_run_id,
        holder: { kind: "run", id: run.id, attempt: run.attempt },
        known: () => servedValues(kernel, db, run),
      };
    }

    async function heldTaskOf(worker: WorkerScope, id: string): Promise<Held> {
      const task = await heldTask(db, worker, id);
      if (!task.subject || !isId(task.subject)) {
        throw forbiddenBecause(
          "This task is not the work of a model run, so it has no rows to land.",
        );
      }
      return {
        tenantId: task.tenant_id,
        workspaceId: task.workspace_id,
        modelRunId: task.subject,
        holder: { kind: "task", id: task.id, attempt: task.attempt },
        known: () => taskValues(kernel, db, task),
      };
    }

    for (const kind of ["runs", "tasks"] as const) {
      const job = kind === "runs" ? "run" : "task";
      const query = kind === "runs" ? RunAttempt : NoQuery;
      const held = (worker: WorkerScope, id: string, asked: { attempt?: number }) =>
        kind === "runs" ? heldRun(worker, id, asked.attempt) : heldTaskOf(worker, id);
      const prefix = `/worker/${kind}/:id/landing`;

      app.post(
        prefix,
        {
          config,
          schema: {
            summary: `Open the landing session of a ${job}'s attempt`,
            description: `Rows a ${job} gives its model run are landed in a session, one for each attempt; asked again, the same one is answered. The answer names the derived table's columns in order with their Postgres types, which every chunk's CSV header must name, and the limits.${kind === "runs" ? " Every landing call names the run's attempt." : ""}`,
            tags: ["worker protocol"],
            params: JobParams,
            querystring: query,
            response: { 200: Landing },
          },
        },
        async ({ worker, params, query: asked }) => {
          const found = await held(worker, params.id, asked);
          const session = await openLanding(kernel, {
            tenantId: found.tenantId,
            workspaceId: found.workspaceId,
            modelRunId: found.modelRunId,
            holder: found.holder,
          });
          return toLanding(kernel, session);
        },
      );

      // A chunk is gzipped CSV, streamed from the request into Postgres as it comes.
      await app.register(async (chunks) => {
        chunks.removeAllContentTypeParsers();
        chunks.addContentTypeParser("*", (_request, payload, done) => done(null, payload));
        chunks.withTypeProvider<TypeBoxTypeProvider>().put(
          `${prefix}/:session/chunks/:sequence`,
          {
            config,
            schema: {
              summary: "Land one chunk of rows",
              description: `Postgres's CSV, with a header row naming the session's columns, gzipped (\`Content-Encoding: gzip\`): at most ${LANDING_LIMITS.chunkRows.toLocaleString("en-US")} rows or ${LANDING_LIMITS.chunkBytes / 1024 / 1024} MB of CSV, ${LANDING_LIMITS.bodyBytes / 1024 / 1024} MB as sent and ${LANDING_LIMITS.inflatedBytes / 1024 / 1024} MB inflated. Sequences go 1, 2, 3, in any order. A chunk sent again is taken once: \`taken\` is false. A value that does not fit its column answers 400 with where, and ends the session. 429 with \`Retry-After\` says to send it again then.`,
              tags: ["worker protocol"],
              consumes: ["text/csv"],
              params: ChunkParams,
              querystring: query,
              headers: Type.Object({
                "content-encoding": Type.Optional(Type.String()),
                "x-landing-first-row": Type.Optional(
                  Type.String({
                    pattern: "^[0-9]{1,12}$",
                    description:
                      "The number in the run of the chunk's first row, from 1, so a refused value is said by its row.",
                  }),
                ),
              }),
              body: Type.Unknown(),
              response: {
                200: Type.Object({ taken: Type.Boolean(), rows: Type.Optional(Type.Integer()) }),
              },
            },
          },
          async ({ worker, params, query: asked, headers, body }) => {
            const stream = body as Readable;
            let session: Awaited<ReturnType<typeof openSession>>;
            try {
              const found = await held(worker, params.id, asked);
              session = await openSession(kernel, found.holder, params.session);
            } catch (error) {
              stream.resume();
              throw error;
            }
            const encoding = (headers["content-encoding"] ?? "identity").trim().toLowerCase();
            if (encoding !== "gzip" && encoding !== "identity") {
              stream.resume();
              throw badRequest("A chunk is gzipped CSV (Content-Encoding: gzip), or CSV as it is.");
            }
            const first = headers["x-landing-first-row"];
            return takeChunk(kernel, session, params.sequence, stream, {
              gzip: encoding === "gzip",
              ...(first ? { firstRow: Number(first) } : {}),
            });
          },
        );
      });

      app.post(
        `${prefix}/:session/commit`,
        {
          config,
          schema: {
            summary: "Commit a landing session",
            description:
              "Says the rows have ended: every chunk from 1 to `chunks` must be taken, holding `rows` rows. Answers 202 at once, and the model's write is queued: the derived table changes, or keeps its rows, as the model run then says.",
            tags: ["worker protocol"],
            params: SessionParams,
            querystring: query,
            body: Type.Object({
              chunks: Type.Integer({ minimum: 0 }),
              rows: Type.Integer({ minimum: 0 }),
            }),
            response: { 202: Landing },
          },
        },
        async ({ worker, params, query: asked, body }, reply) => {
          const found = await held(worker, params.id, asked);
          const session = await openSession(kernel, found.holder, params.session);
          const committed = await commitLanding(kernel, session, body);
          return reply.code(202).send(toLanding(kernel, committed));
        },
      );

      app.post(
        `${prefix}/:session/abort`,
        {
          config,
          schema: {
            summary: "Drop a landing session",
            description:
              "For work that stopped before its rows ended: what was landed is dropped, and nothing is written.",
            tags: ["worker protocol"],
            params: SessionParams,
            querystring: query,
            body: Type.Object({ reason: Type.String({ maxLength: SENT_REASON }) }),
            response: { 204: NoContent },
          },
        },
        async ({ worker, params, query: asked, body }, reply) => {
          const found = await held(worker, params.id, asked);
          const session = await openSession(kernel, found.holder, params.session);
          // What the job was given is masked, as in its failure: first, and the reason is cut
          // after, so a value written across the cut is masked whole.
          await abortLanding(kernel, session, keptReason(body.reason, await found.known()));
          return reply.code(204).send(null);
        },
      );
    }
  };
}
