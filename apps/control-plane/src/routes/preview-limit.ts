import type { FastifyRequest } from "fastify";

/**
 * What one signed-in person may ask in a minute of the previews asked for as they type: an
 * expression's value, a schedule's next times, a model's next runs. Counted after sign-in, by
 * the person, so that people behind one address do not share a limit.
 */
export const PREVIEW_LIMIT = {
  max: 240,
  timeWindow: "1 minute",
  hook: "preHandler" as const,
  keyGenerator: (request: FastifyRequest) =>
    `preview:${request.ctx?.principal.type}:${request.ctx?.principal.id ?? request.ip}`,
};
