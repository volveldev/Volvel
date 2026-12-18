import { timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";

/**
 * What `volvel dev` answers. Its servers send calls on to the instance with the developer's
 * token, so they answer this computer only, at the names a browser on it uses, and the pages
 * they serve: not another site's page, and not a host name that only points here.
 */
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/** Whether a `Host` header names this computer at the server's port. */
export function ownHost(host: string | undefined, port: number): boolean {
  if (host === undefined) return false;
  const named = host.toLowerCase();
  return LOOPBACK.some((name) => named === `${name}:${port}`);
}

/** Whether an `Origin` header is a page of the server at this port. */
export function ownOrigin(origin: string | undefined, port: number): boolean {
  return origin?.startsWith("http://") === true && ownHost(origin.slice("http://".length), port);
}

/** Whether a header says the given secret, compared in constant time. */
export function says(header: string | undefined, secret: string): boolean {
  if (header === undefined) return false;
  const given = Buffer.from(header);
  const wanted = Buffer.from(secret);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

const listen = (server: Server, port: number, host: string) =>
  new Promise<NodeJS.ErrnoException | undefined>((done) => {
    const failed = (error: NodeJS.ErrnoException) => done(error);
    server.once("error", failed);
    server.listen(port, host, () => {
      server.off("error", failed);
      done(undefined);
    });
  });

const close = (server: Server) =>
  new Promise<void>((done) => {
    if (!server.listening) return done();
    server.close(() => done());
    server.closeAllConnections();
  });

/**
 * Listens on 127.0.0.1, and on ::1 at the same port where the computer has it, so that
 * `localhost` reaches the server whichever address it names, and no other computer does. The
 * next port is tried when one is taken, up to 20 on, as the Vite server does; port 0 is any free
 * one. Gives the port.
 */
export async function listenOnLoopback(ipv4: Server, ipv6: Server, wanted: number) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = wanted === 0 ? 0 : wanted + attempt;
    const first = await listen(ipv4, port, "127.0.0.1");
    if (first) {
      if (first.code === "EADDRINUSE" && wanted !== 0) continue;
      throw first;
    }
    const address = ipv4.address();
    const bound = typeof address === "object" && address ? address.port : port;
    const second = await listen(ipv6, bound, "::1");
    if (!second) return bound;
    // A computer with no IPv6 is served on 127.0.0.1 alone.
    if (second.code === "EADDRNOTAVAIL" || second.code === "EAFNOSUPPORT") return bound;
    await close(ipv4);
    if (second.code !== "EADDRINUSE") throw second;
  }
  throw new Error(`No port from ${wanted} to ${wanted + 19} is free on this computer.`);
}

/** Stops both servers of `listenOnLoopback`. */
export function closeBoth(ipv4: Server, ipv6: Server) {
  return Promise.all([close(ipv4), close(ipv6)]).then(() => undefined);
}
