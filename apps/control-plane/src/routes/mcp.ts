import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { derivedToolName } from "@volvel/manifest";
import { Type } from "typebox";
import { boundInside, check, checkMany } from "../kernel/authorize.js";
import { forbidden, HttpError, notFound } from "../kernel/errors.js";
import { access, findWorkspace } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import {
  type Caller,
  mayStartHere,
  type WorkspaceToolOptions,
  workspaceTools,
} from "../kernel/tools/workspace-tools.js";
import { serveTools } from "./mcp-server.js";
import { Id } from "./shared.js";

export type { Caller };
export { mayStartHere };

/** A tool name from a path. Kept under this name for those who import it from here. */
export const toolName = derivedToolName;

/** What MCP's tools are: called over MCP, and a caller's own runs shown as they are (D13). */
const MCP: WorkspaceToolOptions = { via: "mcp", mask: "others" };

/**
 * The Model Context Protocol over the API, for an agent.
 *
 * An agent connects with a service account's API key and is offered one tool
 * per script and per flow that account may start, with the script's own input
 * schema, and tools to read a run and to decide an approval. Every call goes
 * through the same authorization check and the same audit log as the API
 * route that does the same thing. There is nothing here an API client could
 * not do: this is the API in the shape agents speak.
 */
export function mcpRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  return async (app) => {
    app.get(
      "/tenants/:t/service-accounts/:id/tools",
      {
        config: { access: access.tenant("service_account:read") },
        schema: {
          summary: "The tools an agent is offered with a service account's key",
          description:
            "What `tools/list` would answer over the Model Context Protocol in one workspace, " +
            "worked out for the service account and not for the caller. Nothing is run. " +
            "`address` is where an agent connects, with one of the account's API keys. " +
            "Connecting needs `workspace:read` in the workspace, or a binding to a script or " +
            "flow in it; without either `reachable` is false.",
          tags: ["agents"],
          params: Type.Object({ t: Id, id: Id }),
          querystring: Type.Object({ workspace: Id }),
          response: {
            200: Type.Object({
              address: Type.String(),
              reachable: Type.Boolean({
                description:
                  "Whether the account may connect to the workspace's tools at all. Without that an agent is refused.",
              }),
              tools: Type.Array(
                Type.Object({
                  name: Type.String(),
                  description: Type.String(),
                  inputSchema: Type.Object({}, { additionalProperties: true }),
                  outputSchema: Type.Optional(Type.Object({}, { additionalProperties: true })),
                }),
              ),
            }),
          },
        },
      },
      async ({ params, query }) => {
        const account = await kernel.db
          .selectFrom("service_account")
          .select(["id", "name"])
          .where("id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!account) throw notFound("The service account");
        const workspace = await findWorkspace(kernel, params.t, query.workspace);
        const principal = {
          type: "service_account" as const,
          id: account.id,
          name: account.name,
          tenantId: params.t,
        };
        const allowed = async (permission: string, target: Parameters<typeof check>[3]) =>
          (await check(kernel.db, principal, permission, target)).allowed;
        const allowedMany = async (permission: string, targets: Parameters<typeof checkMany>[3]) =>
          (await checkMany(kernel.db, principal, permission, targets)).map((one) => one.allowed);
        const never = async (): Promise<never> => {
          throw new Error("A tool is not run from its listing.");
        };
        const reachable =
          (await allowed("workspace:read", { tenantId: params.t, workspaceId: workspace.id })) ||
          (await boundInside(kernel.db, principal, params.t, workspace.id)) ||
          (await mayStartHere(allowed, params.t, workspace.id));
        const tools = reachable
          ? await workspaceTools(
              kernel,
              { principal, allowed, allowedMany, authorize: never, mutate: never },
              workspace,
              MCP,
            )
          : [];
        return {
          address: `${kernel.config.publicUrl}/api/v1/tenants/${params.t}/workspaces/${workspace.id}/mcp`,
          reachable,
          tools: tools.map(({ name, description, inputSchema, outputSchema }) => ({
            name,
            description,
            inputSchema: inputSchema as Record<string, unknown>,
            ...(outputSchema ? { outputSchema } : {}),
          })),
        };
      },
    );

    app.post(
      "/tenants/:t/service-accounts/:id/tool-calls",
      {
        config: { access: access.tenant("service_account:write") },
        schema: {
          summary: "Calls one of a service account's tools, as the account",
          description:
            "What an agent's `tools/call` would do with the account's key, asked from the " +
            "console to see that it works. The call is the account's: it is refused what the " +
            "account may not do, and a script or flow it starts is started by the account. " +
            "It is real work, with the effects the tool has. The audit log records the member " +
            "who asked, with the account named.",
          tags: ["agents"],
          params: Type.Object({ t: Id, id: Id }),
          body: Type.Object({
            workspace: Id,
            tool: Type.String({ minLength: 1, maxLength: 200 }),
            arguments: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
          }),
          response: {
            200: Type.Object({
              tool: Type.String(),
              isError: Type.Boolean({
                description:
                  "Whether the agent would be told the call failed: a refusal, or a run that failed.",
              }),
              result: Type.Unknown(),
            }),
          },
        },
      },
      async ({ ctx, params, body }) => {
        const account = await kernel.db
          .selectFrom("service_account")
          .select(["id", "name"])
          .where("id", "=", params.id)
          .where("tenant_id", "=", params.t)
          .executeTakeFirst();
        if (!account) throw notFound("The service account");
        const workspace = await findWorkspace(kernel, params.t, body.workspace);
        const principal = {
          type: "service_account" as const,
          id: account.id,
          name: account.name,
          tenantId: params.t,
        };
        await ctx.mutate((_trx, audit) =>
          audit({
            action: "service_account.tool_tried",
            targetType: "service_account",
            targetId: account.id,
            tenantId: params.t,
            workspaceId: workspace.id,
            details: { tool: body.tool },
          }),
        );
        const allowed = async (permission: string, target: Parameters<typeof check>[3]) =>
          (await check(kernel.db, principal, permission, target)).allowed;
        const caller: Caller = {
          principal,
          allowed,
          allowedMany: async (permission, targets) =>
            (await checkMany(kernel.db, principal, permission, targets)).map((one) => one.allowed),
          authorize: async (permission, target) => {
            if (!(await allowed(permission, target))) throw forbidden(permission);
          },
          // The change is the member's to answer for, made as the account.
          mutate: (change) =>
            ctx.mutate((trx, audit) =>
              change(trx, (input) =>
                audit({
                  ...input,
                  details: { ...input.details, asServiceAccount: account.id, via: "console" },
                }),
              ),
            ),
        };
        const reachable =
          (await allowed("workspace:read", { tenantId: params.t, workspaceId: workspace.id })) ||
          (await boundInside(kernel.db, principal, params.t, workspace.id)) ||
          (await mayStartHere(allowed, params.t, workspace.id));
        const tool = reachable
          ? (await workspaceTools(kernel, caller, workspace, MCP)).find(
              (one) => one.name === body.tool,
            )
          : undefined;
        if (!tool) {
          return {
            tool: body.tool,
            isError: true,
            result: { error: `There is no tool ${body.tool}, or the account may not use it.` },
          };
        }
        try {
          const result = await tool.call(body.arguments ?? {});
          return { tool: tool.name, isError: tool.failed?.(result) ?? false, result };
        } catch (error) {
          if (error instanceof HttpError && error.statusCode < 500) {
            return {
              tool: tool.name,
              isError: true,
              result: {
                error: error.message,
                ...(error.issues?.length ? { problems: error.issues } : {}),
              },
            };
          }
          throw error;
        }
      },
    );

    app.post(
      "/tenants/:t/workspaces/:w/mcp",
      {
        config: {
          access: access.custom(
            "Needs an API key, usually a service account's, that holds `workspace:read`. Each tool then asks for what it does.",
          ),
        },
        schema: {
          summary: "The Model Context Protocol, for an agent",
          description:
            "Streamable HTTP, with no session: each request stands alone. Authenticate with an " +
            "API key, usually a service account's. The tools offered are the scripts and flows " +
            "the caller may start, with `get_run`, `get_flow_run`, and the approval tools when " +
            "the caller may read and decide approvals. A script's tool takes the script's own " +
            "input schema, and a flow's tool the input its manual trigger declares. The caller " +
            "needs `workspace:read` in the workspace to connect, or a binding to a script or " +
            "flow in it, such as the `agent_runner` role an agent is offered one with; it is " +
            "then offered those alone.",
          tags: ["agents"],
          params: Type.Object({ t: Id, w: Id }),
          body: Type.Unknown(),
          response: {
            200: Type.Unknown({
              description: "A JSON-RPC answer, as the Model Context Protocol defines it.",
            }),
          },
        },
      },
      async (request, reply) => {
        const { ctx, params } = request;
        const workspace = await findWorkspace(kernel, params.t, params.w);
        if (ctx.principal.type === "anonymous") {
          throw new HttpError(
            401,
            "unauthenticated",
            "Send an API key to use this workspace's tools.",
          );
        }
        // Someone with nothing in this workspace is told nothing about it. Someone bound to
        // single scripts or flows in it, as an agent offered them, reaches those.
        if (
          !(await boundInside(kernel.db, ctx.principal, params.t, params.w)) &&
          !(await mayStartHere(
            (permission, target) => ctx.allowed(permission, target),
            params.t,
            params.w,
          ))
        ) {
          await ctx.authorize("workspace:read", { tenantId: params.t, workspaceId: params.w });
        }

        await serveTools(
          request,
          reply,
          { name: `volvel:${workspace.slug}`, version: kernel.version },
          () => workspaceTools(kernel, ctx, workspace, MCP),
        );
      },
    );
  };
}
