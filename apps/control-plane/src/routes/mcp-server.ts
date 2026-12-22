import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { EgressRefused } from "../kernel/egress.js";
import { HttpError } from "../kernel/errors.js";
import type { Tool } from "../kernel/tools/tool.js";
import { databaseRefusal } from "../problem.js";

/**
 * Answers one Model Context Protocol request over Streamable HTTP, with no session: each request
 * stands alone. The tools are worked out when first asked for, from what the caller may do now.
 * Shared by the workspace's endpoint and the instance's.
 */
export async function serveTools(
  request: FastifyRequest,
  reply: FastifyReply,
  info: { name: string; version: string },
  loadTools: () => Promise<Tool[]>,
): Promise<void> {
  const server = new Server(info, { capabilities: { tools: {} } });
  let tools: Tool[] | undefined;
  // An agent is told a failure in Volvel's words. The library sends on whatever is thrown, so an
  // error of the database, or of the instance itself, is kept to the log.
  const told = (error: unknown): HttpError => {
    if (error instanceof HttpError) return error;
    if (error instanceof EgressRefused) {
      return new HttpError(400, "egress_refused", error.message);
    }
    request.log.error({ err: error }, "an agent's request failed");
    return (
      databaseRefusal(error) ??
      new HttpError(
        500,
        "internal_error",
        "Something went wrong on the instance. Try again. If it happens again, an operator can find the reason in the instance's logs.",
      )
    );
  };
  const load = async () => {
    tools ??= await loadTools().catch((error) => {
      throw told(error);
    });
    return tools;
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (await load()).map(({ name, description, inputSchema, outputSchema }) => ({
      name,
      description,
      inputSchema: inputSchema as { type: "object" },
      ...(outputSchema ? { outputSchema: outputSchema as { type: "object" } } : {}),
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params: call }) => {
    const tool = (await load()).find((one) => one.name === call.name);
    const text = (value: unknown, isError = false, structured = false) => ({
      content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
      ...(structured ? { structuredContent: value as Record<string, unknown> } : {}),
      ...(isError ? { isError: true } : {}),
    });
    if (!tool) {
      return text({ error: `There is no tool ${call.name}, or you may not use it.` }, true);
    }
    try {
      const answer = await tool.call((call.arguments ?? {}) as Record<string, unknown>);
      // A run that failed is the tool's failure, though the call itself went through.
      return text(answer, tool.failed?.(answer) ?? false, Boolean(tool.outputSchema));
    } catch (thrown) {
      const error = told(thrown);
      // A refusal is the tool's answer, for the agent to read, not a protocol failure.
      if (error.statusCode < 500) {
        return text(
          {
            error: error.message,
            ...(error.issues?.length ? { problems: error.issues } : {}),
          },
          true,
        );
      }
      throw error;
    }
  });

  // No session: the library asks for that to be said with an explicit `undefined`,
  // which its own types do not allow under this project's settings.
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  } as unknown as ConstructorParameters<typeof StreamableHTTPServerTransport>[0]);
  reply.hijack();
  reply.raw.on("close", () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(request.raw, reply.raw, request.body);
}
