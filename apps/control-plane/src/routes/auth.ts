import type { FastifyPluginAsync } from "fastify";
import { CLIENT_ADDRESS_HEADER } from "../kernel/auth.js";
import { readOnly } from "../kernel/errors.js";
import { access } from "../kernel/http.js";
import type { Kernel } from "../kernel/kernel.js";
import { oddBody } from "../kernel/request-text.js";
import { sendProblem } from "../problem.js";

/**
 * Sign-in, sign-out, session and password routes, served by the
 * authentication library. Its responses pass through, except errors, which are
 * rewritten as problem details like every other route's.
 */
export function authRoutes(kernel: Kernel): FastifyPluginAsync {
  return async (app) => {
    app.route({
      method: ["GET", "POST"],
      url: "/auth/*",
      config: { access: access.public },
      // Described by merging the library's own description into /openapi.json.
      schema: { hide: true },
      handler: async (request, reply) => {
        // Members sign in at the instance's own address and nowhere else.
        if ((await kernel.hosts.place(request)).kind !== "main") {
          return sendProblem(request, reply, 404);
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        // The library is told one address, ours. A caller cannot say another.
        headers.delete("x-forwarded-for");
        headers.set(CLIENT_ADDRESS_HEADER, request.ip);
        const hasBody = request.method === "POST" && request.body !== undefined;
        const response = await kernel.auth.handler(
          new Request(new URL(request.url, kernel.config.publicUrl), {
            method: request.method,
            headers,
            ...(hasBody ? { body: JSON.stringify(request.body) } : {}),
          }),
        );

        for (const cookie of response.headers.getSetCookie()) {
          reply.header("set-cookie", cookie);
        }
        const text = await response.text();
        // The library says only that it failed. A database taking no writes is said as such.
        if (response.status >= 500 && (await kernel.readOnly().catch(() => false))) {
          throw readOnly();
        }
        // Nor does it say that the database refused a character of what was sent.
        const odd = response.status >= 500 ? oddBody(request) : undefined;
        if (odd) throw odd;
        if (response.status >= 400) {
          let parsed: { code?: string; message?: string } = {};
          try {
            parsed = JSON.parse(text);
          } catch {
            // Not JSON. The status code alone describes the problem.
          }
          return sendProblem(request, reply, response.status, {
            ...(parsed.code ? { passedOn: parsed.code.toLowerCase() } : {}),
            ...(parsed.message ? { detail: parsed.message } : {}),
          });
        }
        response.headers.forEach((value, name) => {
          if (name !== "set-cookie" && name !== "content-length") reply.header(name, value);
        });
        return reply.code(response.status).send(text === "" ? null : text);
      },
    });
  };
}
