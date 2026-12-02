import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { PATH_PATTERN } from "@volvel/manifest";
import { Type } from "typebox";
import { enterDrafts, screenAt } from "../kernel/drafts.js";
import { badRequest, forbiddenBecause, notFound } from "../kernel/errors.js";
import { access, findWorkspace, type RequestContext, type WorkspaceRef } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { EXPIRY_MS, HEARTBEAT_MS } from "../kernel/presence.js";
import { Id, NoContent } from "./shared.js";

const PathParams = Type.Object({ t: Id, w: Id, "*": Type.String() });
const pathPattern = new RegExp(PATH_PATTERN);
const Session = Type.String({
  pattern: "^[A-Za-z0-9_-]{8,64}$",
  description: "The tab's own random id, the same for as long as the editor is open.",
});

const Present = Type.Object({
  key: Type.String({ description: "Tells two apart while they stay. Nothing else." }),
  name: Type.String({ description: "Their name, the only thing said about them." }),
  state: Type.Union(
    [
      Type.Literal("editing"),
      Type.Literal("viewing"),
      Type.Literal("reading"),
      Type.Literal("preparing"),
    ],
    {
      description:
        "`editing` or `viewing`: the draft's editor is open, by someone who may change it or not. `reading` or `preparing`: the assistant reads it, or prepares a change to it.",
    },
  ),
  assistant: Type.Boolean({ description: "It is someone's assistant, named by `name`." }),
  you: Type.Boolean({
    description: "The one asking, in another tab, or their own assistant.",
  }),
});

const People = Type.Object({
  people: Type.Array(Present, { description: "Everyone else in the draft. Empty when alone." }),
  heartbeatMs: Type.Integer({ description: "How often an open editor says it is still there." }),
  expiryMs: Type.Integer({ description: "How long one who stopped saying so is still shown." }),
});

const ACCESS =
  "Needs `resource:read` in the workspace, or `interface:read` or `doc:read` alone for drafts of those kinds. Only a member signed in to the console is shown in a draft.";

/**
 * Who is in a draft (#276): the people with its editor open, and the assistant while it reads it
 * or prepares a change. Held in memory and shared between replicas (`kernel/presence.ts`); the
 * stream's `presence` event says when to ask again.
 */
export function presenceRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  const base = "/tenants/:t/workspaces/:w/presence/*";
  const { presence } = kernel.stream;

  function pathOf(params: { "*": string }): string {
    const path = params["*"];
    if (!pathPattern.test(path) || path.length > 255) {
      throw badRequest("The resource path is not valid.");
    }
    return path;
  }

  /**
   * The draft, for someone who may read it. Someone who may not is told it is not there, so they
   * never learn that it is open.
   */
  async function enter(ctx: RequestContext, params: { t: string; w: string; "*": string }) {
    if (ctx.principal.type !== "member" || ctx.principal.id === null) {
      throw forbiddenBecause("Only a member signed in to the console is shown in a draft.");
    }
    const path = pathOf(params);
    const workspace: WorkspaceRef = await findWorkspace(kernel, params.t, params.w);
    ctx.workspace = workspace;
    const { full, held } = await enterDrafts(ctx, workspace, "resource:read");
    if (!full && !(await screenAt(kernel, workspace, path, held))) {
      throw notFound(`A draft at ${path}`);
    }
    return {
      workspace,
      path,
      place: { tenantId: workspace.tenantId, workspaceId: workspace.id, path },
      who: `member:${ctx.principal.id}`,
    };
  }

  /** Whether the caller may change the draft, which makes their open editor one that edits it. */
  async function mayWrite(ctx: RequestContext, workspace: WorkspaceRef, path: string) {
    try {
      const { full, held } = await enterDrafts(ctx, workspace, "resource:write");
      return full || (await screenAt(kernel, workspace, path, held)) === true;
    } catch {
      return false;
    }
  }

  const answer = (place: Parameters<typeof presence.list>[0], who: string, session?: string) => ({
    people: presence.list(place, { who, session }),
    heartbeatMs: HEARTBEAT_MS,
    expiryMs: EXPIRY_MS,
  });

  return async (app) => {
    app.get(
      base,
      {
        config: { access: access.custom(ACCESS) },
        schema: {
          summary: "Who else is in a draft",
          description:
            "The people with the draft's editor open, and anyone's assistant while it reads the draft or prepares a change to it. Each is named and nothing more. `session` leaves out the asking tab itself.",
          tags: ["authoring"],
          params: PathParams,
          querystring: Type.Object({ session: Type.Optional(Session) }),
          response: { 200: People },
        },
      },
      async ({ ctx, params, query }) => {
        const { place, who } = await enter(ctx, params);
        return answer(place, who, query.session);
      },
    );

    app.put(
      base,
      {
        config: { access: access.custom(ACCESS) },
        schema: {
          summary: "Say that this tab has the draft's editor open",
          description:
            "Sent when an editor opens and every `heartbeatMs` after. One that stops is dropped after `expiryMs`. `editing` asks to be shown as editing: it is granted to someone who may change the draft, and anyone else is shown as viewing. Answers who else is there.",
          tags: ["authoring"],
          params: PathParams,
          body: Type.Object({
            session: Session,
            editing: Type.Boolean({ description: "The editor lets them change the draft." }),
          }),
          response: { 200: People },
        },
      },
      async ({ ctx, params, body }) => {
        const { workspace, path, place, who } = await enter(ctx, params);
        const editing = body.editing && (await mayWrite(ctx, workspace, path));
        const person = await kernel.db
          .selectFrom("member")
          .select("name")
          .where("id", "=", ctx.principal.id as string)
          .executeTakeFirst();
        // Presence keeps nothing: it is held in memory for seconds, and is nobody's data.
        ctx.mutated = true;
        const took = await presence.open(place, {
          session: body.session,
          who,
          name: person?.name ?? "Someone",
          state: editing ? "editing" : "viewing",
        });
        if (!took) throw badRequest("This session is someone else's. Open the editor again.");
        return answer(place, who, body.session);
      },
    );

    app.delete(
      base,
      {
        config: { access: access.custom(ACCESS) },
        schema: {
          summary: "Say that this tab closed the draft's editor",
          description:
            "Sent when an editor closes or the page goes away, so the others see it go at once rather than after `expiryMs`. Only the tab's own member may close its session.",
          tags: ["authoring"],
          params: PathParams,
          querystring: Type.Object({ session: Session }),
          response: { 204: NoContent },
        },
      },
      async ({ ctx, params, query }, reply) => {
        const { place, who } = await enter(ctx, params);
        ctx.mutated = true;
        await presence.close(place, { session: query.session, who });
        return reply.code(204).send(null);
      },
    );
  };
}
