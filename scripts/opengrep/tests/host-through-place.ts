import type { FastifyRequest } from "fastify";

export async function bad(request: FastifyRequest) {
  // ruleid: host-through-place
  const header = request.headers.host;
  // ruleid: host-through-place
  const forwarded = request.headers["x-forwarded-host"];
  // ruleid: host-through-place
  const host = request.host;
  // ruleid: host-through-place
  const name = request.hostname;
  return [header, forwarded, host, name];
}

export async function good(request: FastifyRequest, domain: { hostname: string }) {
  // ok: host-through-place
  const place = await kernel.hosts.place(request);
  // ok: host-through-place
  const registered = domain.hostname;
  // ok: host-through-place
  const url = new URL("https://example.com").hostname;
  return [place, registered, url];
}
