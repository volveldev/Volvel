import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import { keepBodies } from "../kernel/data/exact-json.js";
import { badRequest } from "../kernel/errors.js";
import { access, guestLimit, type RequestContext } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { runAction } from "../kernel/pages/act.js";
import { PRESS_KEY } from "../kernel/pages/once.js";
import { isTimeZone } from "../kernel/zones.js";
import { AnyObject, Id } from "./shared.js";

/**
 * Runs one action of a page (S9, decision 0004). A deployed action is its own grant: whoever may
 * open the app may run it, and it changes only what it names. The work is in `kernel/pages/act.ts`.
 */
export function pageActionRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    keepBodies(app);
    app.post(
      "/tenants/:t/workspaces/:w/page-actions",
      {
        config: {
          access: access.custom(
            "Needs what the action itself needs: it runs as the caller. An app may call it for someone who is not signed in where the app is open to anyone.",
          ),
          rateLimit: guestLimit,
        },
        schema: {
          summary: "Run an action of a page",
          description:
            "Runs the action a widget holds at `at`: `on/<event>`, `config/<property>` or " +
            "`config/<property>/<index>/action`. The records it works on are read as the caller " +
            "reads them, under each table's row policy. The `when` conditions are checked again " +
            "on the server (403 with the words if they no longer hold). Data steps run in one " +
            "transaction and change only the fields they name, as the action's own grant: the " +
            "caller needs `app:read` on an app that serves the page, not `data:write`. Flows and " +
            "scripts start after the commit, as the caller, marked with where they came from. " +
            "`inputs` holds what the confirmation asked, or what a form was given, by field " +
            "name; an input the action doesn't ask for is refused. A dashboard's actions run no " +
            "data step. An action that names groups in `runBy` is run only by their members (403 " +
            '"Only A and B can do this." otherwise). `records.events` (1 to 200 IDs) runs the ' +
            "action once per row, all in one transaction: if one row can't, none changes; " +
            '`changed` says how many. `at: "config/edit"` on a Record detail with `edit` on ' +
            "updates, from `inputs` by column, the columns it shows, on `records.this`. With `draft`, the draft is run, for someone who may edit it in a dev " +
            "workspace. Answers the steps the browser does next, with each record named by its ID.",
          tags: ["apps", "dashboards"],
          params: Type.Object({ t: Id, w: Id }),
          body: Type.Object(
            {
              of: Type.Union([Type.Literal("interface"), Type.Literal("dashboard")]),
              path: Type.String({ minLength: 1, maxLength: 255 }),
              page: Type.Optional(Type.String({ maxLength: 40 })),
              widget: Type.String({ minLength: 1, maxLength: 40 }),
              at: Type.String({ minLength: 1, maxLength: 120 }),
              records: Type.Optional(
                Type.Object(
                  {
                    this: Type.Optional(Type.String({ maxLength: 200 })),
                    event: Type.Optional(Type.String({ maxLength: 200 })),
                    events: Type.Optional(
                      Type.Array(Type.String({ maxLength: 200 }), { minItems: 1, maxItems: 200 }),
                    ),
                  },
                  { additionalProperties: false },
                ),
              ),
              inputs: Type.Optional(AnyObject),
              draft: Type.Optional(Type.Boolean()),
              idempotencyKey: Type.Optional(
                Type.String({
                  pattern: PRESS_KEY,
                  description:
                    "A version 7 UUID in small letters, a new one for each time the action is meant to run. When no answer came, send the same request again with the same key: a flow or a script starts once, and an action that makes a row runs its data steps once. The row takes the time in its ID from the key, so this holds while the key is less than a day old. Other values in the request make it another request. An action that only updates or deletes is run again. A caller who is not signed in is not told apart from others, so the key does nothing for them.",
                }),
              ),
              zone: Type.Optional(
                Type.String({
                  maxLength: 64,
                  description:
                    "The reader's time zone, such as America/Los_Angeles: what a step's today and now are, and where a day begins for a time. UTC when left out.",
                }),
              ),
            },
            { additionalProperties: false },
          ),
          response: {
            200: Type.Object({
              client: Type.Array(AnyObject),
              made: Type.Optional(Type.Object({ table: Type.String(), id: Type.String() })),
              message: Type.Optional(Type.String()),
              changed: Type.Optional(Type.Integer()),
              started: Type.Optional(
                Type.Integer({ description: "How many scripts and flows it started." }),
              ),
              firstDoneAt: Type.Optional(
                Type.String({
                  format: "date-time",
                  description:
                    "When an earlier request with this `idempotencyKey` did it. It is there only when the repeat did nothing new: it changed no row, and each script and flow had started. To do it once more, send a new key.",
                }),
              ),
              notStarted: Type.Optional(
                Type.Array(Type.Object({ do: Type.String(), path: Type.String() }), {
                  description: "What could not be started after the data was saved.",
                }),
              ),
            }),
          },
        },
      },
      async ({ ctx, params, body, raw }) => {
        if (body.zone !== undefined && !isTimeZone(body.zone)) {
          throw badRequest(`${body.zone} is not a time zone.`);
        }
        return runAction(kernel, ctx as RequestContext, params, body, raw);
      },
    );
  };
}
