/**
 * Key-shaped text in what the person is about to send. Anything in a chat message goes to the AI
 * provider and stays in the conversation, so a password or key is noticed before it leaves.
 */
export type Secret = { start: number; end: number; kind: string };

/** What Remove it puts in place of a secret. */
const REMOVED = "[removed]";

const NAMES =
  "password|passwd|pwd|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|secret[_-]?key|client[_-]?secret|auth[_-]?token";

/** A pattern (with the `d` flag when it has a group), and the group of it that is the secret. */
const PATTERNS: { kind: string; re: RegExp; group?: number }[] = [
  {
    kind: "password",
    // `password=hunter2`, `api_key=abc123`: the value is the secret.
    re: new RegExp(`\\b(?:${NAMES})["']?\\s*=\\s*["']?([^\\s"',;&]{4,})`, "gid"),
    group: 1,
  },
  {
    kind: "password",
    // With a colon a plain word is more likely a sentence ("password: required"): the value
    // must have a digit or a mark in it.
    re: new RegExp(
      `\\b(?:${NAMES})["']?\\s*:\\s*["']?((?=[^\\s"',;]*[^A-Za-z\\s"',;.])[^\\s"',;]{4,})`,
      "gid",
    ),
    group: 1,
  },
  {
    kind: "connection string",
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]+)@/dgi,
    group: 1,
  },
  { kind: "key", re: /\bsk-ant-[A-Za-z0-9_-]{16,}/dg },
  { kind: "key", re: /\bsk-[A-Za-z0-9_-]{20,}/dg },
  { kind: "key", re: /\b[spr]k_(?:live|test)_[A-Za-z0-9]{16,}/dg },
  { kind: "key", re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/dg },
  { kind: "key", re: /\bgithub_pat_[A-Za-z0-9_]{20,}/dg },
  { kind: "key", re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/dg },
  { kind: "key", re: /\bAKIA[0-9A-Z]{16}\b/dg },
  { kind: "key", re: /\bAIza[0-9A-Za-z_-]{35}/dg },
  { kind: "key", re: /\bglpat-[A-Za-z0-9_-]{16,}/dg },
  { kind: "token", re: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/dg },
  {
    kind: "private key",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*$)/dg,
  },
  { kind: "token", re: /\bBearer\s+([A-Za-z0-9._~+/=-]{16,})/dg, group: 1 },
];

/** The spans of key-shaped text in `text`, in order, none overlapping. */
export function secretsIn(text: string): Secret[] {
  const found: Secret[] = [];
  for (const { kind, re, group } of PATTERNS) {
    for (const match of text.matchAll(re)) {
      const span = match.indices?.[group ?? 0];
      // What Remove it left is not a secret: removing it again would never end.
      if (span && text.slice(span[0], span[1]) !== REMOVED) {
        found.push({ start: span[0], end: span[1], kind });
      }
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Secret[] = [];
  for (const one of found) {
    const last = merged[merged.length - 1];
    if (last && one.start <= last.end) last.end = Math.max(last.end, one.end);
    else merged.push({ ...one });
  }
  return merged;
}

/** The text with each secret span replaced by `[removed]`, doubled spaces tidied. */
export function withoutSecrets(text: string): string {
  let out = "";
  let at = 0;
  for (const { start, end } of secretsIn(text)) {
    out += `${text.slice(at, start)}${REMOVED}`;
    at = end;
  }
  out += text.slice(at);
  return out.replace(/[ \t]{2,}/g, " ");
}
