import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { Config } from "../config.js";
import { MemoryLimiter } from "./apps/limit.js";
import { access } from "./http.js";
import type { Kernel } from "./kernel.js";

/** Where a browser sends what the console's policy refused (or, in report-only mode, would refuse). */
export const POLICY_REPORT_PATH = "/api/v1/instance/policy-reports";

/** Whether the console's content security policy refuses, or only reports, what breaks it. */
export type PolicyMode = Config["contentSecurityPolicy"];

/**
 * What a page of the console may load and run (#892). Its scripts are its own files and the inline
 * scripts of its page, which carry the nonce of that one answer: no other inline script, no
 * `eval`, no plugin. Monaco's workers and the layout worker are files of the build, so `'self'`.
 *
 * - Styles may be inline: React writes `style` attributes, and Monaco and Mermaid add style
 *   elements as they draw. A style cannot run script.
 * - Pictures may come from any https address: a picture in a doc a tenant writes, and one a query
 *   answers, which the person chooses to show. `data:` and `blob:` are icons the console makes.
 * - Frames are the instance's own addresses only: a widget's frame, an app and the docs (p34-b4r).
 * - Nothing frames the console but itself (p35).
 */
export function consolePolicy(options: { nonce?: string; frames: readonly string[] }): string {
  return [
    "default-src 'self'",
    options.nonce ? `script-src 'self' 'nonce-${options.nonce}'` : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    `frame-src ${options.frames.join(" ")}`,
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    // `report-uri`, not `report-to`: a browser that knows `report-to` ignores `report-uri`, and
    // Chrome holds such reports back and loses them when the page closes. A report the instance
    // never sees helps no operator.
    `report-uri ${POLICY_REPORT_PATH}`,
  ].join("; ");
}

/**
 * What is refused in either mode. A report-only policy cannot hold `frame-ancestors`, and the
 * frames and plugins were refused before the script policy existed: report-only mode does not
 * loosen them.
 */
export function consoleBasePolicy(frames: readonly string[]): string {
  return [
    `frame-src ${frames.join(" ")}`,
    "frame-ancestors 'self'",
    "object-src 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/** A new nonce for one answer: 128 random bits. */
export function newNonce(): string {
  return randomBytes(16).toString("base64");
}

/** The console's page with every script element given the nonce of this answer. */
export function withNonce(html: string, nonce: string): string {
  return html.replace(/<script(?=[\s>])/gi, `<script nonce="${nonce}"`);
}

/** The headers every answer of the control plane carries, unless the route set its own. */
function standardHeaders(reply: FastifyReply, httpsHere: boolean) {
  if (reply.getHeader("x-content-type-options") === undefined)
    reply.header("x-content-type-options", "nosniff");
  if (reply.getHeader("referrer-policy") === undefined)
    reply.header("referrer-policy", "strict-origin-when-cross-origin");
  if (httpsHere && reply.getHeader("strict-transport-security") === undefined)
    reply.header("strict-transport-security", "max-age=31536000");
}

/**
 * Sets the console's policy on an answer: in force, or reported only with the frames and plugins
 * still refused. A page with no nonce runs no inline script at all.
 */
export function setConsolePolicy(
  reply: FastifyReply,
  mode: PolicyMode,
  frames: readonly string[],
  nonce?: string,
) {
  const policy = consolePolicy({ frames, ...(nonce ? { nonce } : {}) });
  if (mode === "enforce") {
    reply.header("content-security-policy", policy);
  } else {
    reply.header("content-security-policy", consoleBasePolicy(frames));
    reply.header("content-security-policy-report-only", policy);
  }
  // A window the console opens, or that opens it, from another site gets no handle on it.
  reply.header("cross-origin-opener-policy", "same-origin");
}

/** The addresses a page of the console may frame. */
export function consoleFrames(kernel: Kernel): string[] {
  return [...new Set(["'self'", kernel.hosts.mainOrigin, kernel.hosts.appsOrigin])];
}

/**
 * The standard headers on every answer, and the console's policy on each of its pages that did not
 * set a policy of its own. Apps and their pages set their own (decision 0008), and keep them.
 */
export function installSecurityHeaders(app: FastifyInstance, kernel: Kernel): void {
  const https = kernel.config.publicUrl.startsWith("https:");
  const frames = consoleFrames(kernel);
  app.addHook("onSend", async (request, reply, payload) => {
    // Only on the instance's own addresses: a hostname a tenant registered for an app is theirs.
    const own =
      https &&
      (await kernel.hosts.place(request).then(
        (place) => place.kind !== "domain",
        () => false,
      ));
    standardHeaders(reply, own);
    if (
      String(reply.getHeader("content-type") ?? "").startsWith("text/html") &&
      reply.getHeader("content-security-policy") === undefined
    ) {
      setConsolePolicy(reply, kernel.config.contentSecurityPolicy, frames);
    }
    return payload;
  });
}

/**
 * The console's page, as its build left it, given a nonce at each answer. Read once; compressed at
 * each answer, since no two answers are alike (it is a few kilobytes).
 */
export function consolePage(directory: string, kernel: Kernel) {
  const file = join(directory, "index.html");
  let html: string | undefined;
  const frames = consoleFrames(kernel);
  return (request: FastifyRequest, reply: FastifyReply) => {
    html ??= existsSync(file) ? readFileSync(file, "utf8") : "";
    const nonce = newNonce();
    const body = Buffer.from(withNonce(html, nonce));
    setConsolePolicy(reply, kernel.config.contentSecurityPolicy, frames, nonce);
    reply
      .code(200)
      .header("content-type", "text/html; charset=utf-8")
      // A nonce is good for one answer: the page is never answered from a cache as it was.
      .header("cache-control", "no-cache")
      .header("vary", "accept-encoding");
    const accepts = String(request.headers["accept-encoding"] ?? "");
    if (/\bbr\b/.test(accepts)) {
      return reply
        .header("content-encoding", "br")
        .send(brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }));
    }
    if (/\bgzip\b/.test(accepts)) {
      return reply.header("content-encoding", "gzip").send(gzipSync(body));
    }
    return reply.send(body);
  };
}

/** The most of one report that is read, and the most of it that is logged. */
export const POLICY_REPORT_BYTES = 16 * 1024;
const FIELD_CHARS = 300;

/** What a report says, cut short: from `report-uri` (`csp-report`) or the Reporting API. */
export function reportsIn(body: unknown): Record<string, string | number>[] {
  const items: unknown[] = Array.isArray(body)
    ? body
        .filter((one) => (one as { type?: unknown })?.type === "csp-violation")
        .map((one) => (one as { body?: unknown }).body)
    : [(body as { "csp-report"?: unknown } | undefined)?.["csp-report"]];
  const out: Record<string, string | number>[] = [];
  for (const item of items.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const given = item as Record<string, unknown>;
    const pick = (...names: string[]) => {
      for (const name of names) {
        const value = given[name];
        if (typeof value === "string") return value.slice(0, FIELD_CHARS);
        if (typeof value === "number" && Number.isFinite(value)) return value;
      }
      return undefined;
    };
    const report: Record<string, string | number> = {};
    for (const [key, names] of Object.entries({
      page: ["documentURL", "document-uri"],
      directive: ["effectiveDirective", "effective-directive", "violated-directive"],
      blocked: ["blockedURL", "blocked-uri"],
      source: ["sourceFile", "source-file"],
      line: ["lineNumber", "line-number"],
      column: ["columnNumber", "column-number"],
      sample: ["sample", "script-sample"],
      disposition: ["disposition"],
    })) {
      const value = pick(...names);
      if (value !== undefined) report[key] = value;
    }
    // Only the path of the page: its query may hold what a person typed.
    if (typeof report.page === "string") report.page = report.page.replace(/[?#].*$/, "");
    if (Object.keys(report).length > 0) out.push(report);
  }
  return out;
}

/**
 * Where a browser reports what the console's policy refused. Each is logged, at most thirty a
 * minute from one address and three hundred a minute in all, so a page that breaks the policy in
 * a loop, or someone who posts reports, cannot fill the log. A report is at most 16 KB.
 */
export function policyReportRoutes(kernel: Kernel): FastifyPluginAsyncTypebox {
  const perAddress = new MemoryLimiter(30, 60);
  const overall = new MemoryLimiter(300, 60);
  return async (app) => {
    // `report-uri` sends one report as `application/csp-report`; the Reporting API a list.
    for (const type of ["application/csp-report", "application/reports+json"]) {
      app.addContentTypeParser(
        type,
        { parseAs: "string", bodyLimit: POLICY_REPORT_BYTES },
        (_request, body, done) => {
          try {
            done(null, JSON.parse(body as string));
          } catch {
            done(null, undefined);
          }
        },
      );
    }
    app.post(
      POLICY_REPORT_PATH.replace(/^\/api\/v1/, ""),
      {
        bodyLimit: POLICY_REPORT_BYTES,
        config: { access: access.public, traced: false },
        schema: {
          summary:
            "Where a browser reports a page that broke the console's content security policy",
          description:
            "For browsers. Takes a report as `application/csp-report` or `application/reports+json`, of at most 16 KB, and writes what it says to the instance's log. Always answers 204.",
          tags: ["instance"],
          response: { 204: Type.Null() },
        },
      },
      async (request, reply) => {
        if ((await perAddress.allow(request.ip)) && (await overall.allow("all"))) {
          for (const report of reportsIn(request.body)) {
            kernel.log.warn(
              { policyViolation: report },
              "a page of the console broke its content security policy",
            );
          }
        }
        return reply.code(204).send(null);
      },
    );
  };
}
