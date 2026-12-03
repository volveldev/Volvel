import { STATUS_CODES } from "node:http";
import type { IncomingMessage } from "node:http";
// ruleid: egress-through-guard
import { Agent } from "undici";
// ruleid: egress-through-guard
import https from "node:https";
// ruleid: egress-through-guard
import { request } from "node:http";
import { guardedFetch } from "./egress.js";

export async function bad(url: string) {
  // ruleid: egress-through-guard
  await fetch(url);
  // ruleid: egress-through-guard
  await globalThis.fetch(url, { method: "POST" });
}

export async function good(url: string, message: IncomingMessage) {
  // ok: egress-through-guard
  await guardedFetch(url);
  // ok: egress-through-guard
  const fetchRef = (ref: string) => git.fetch({ ref });
  return [STATUS_CODES[200], message, fetchRef];
}
