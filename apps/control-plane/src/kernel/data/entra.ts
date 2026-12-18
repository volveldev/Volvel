/**
 * Signing in to a SQL Server with Microsoft Entra ID (decision 0025 §3): the control plane asks
 * Entra for a token with the client credentials grant, through the egress guard, and serves a
 * worker the token alone. The client secret, or the certificate and its key, never leave it.
 * `@azure/identity` is not used here: its requests would go around the egress guard.
 *
 * Tokens are kept in memory, per binding as it stands (its `updated_at`), never written down. A
 * token is used while it has what it is needed for left, plus five minutes; otherwise a new one is
 * asked for. One request at a time per binding.
 */
import {
  constants,
  createHash,
  createPrivateKey,
  type KeyObject,
  randomUUID,
  sign,
  X509Certificate,
} from "node:crypto";
import { EntraRefused } from "@volvel/manifest";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import { guardedFetch } from "../egress.js";
import { badRequest } from "../errors.js";

/** Where Entra's token service is: the public Azure cloud only (decision 0025 §7). */
const ENTRA_AUTHORITY = "https://login.microsoftonline.com";
/** What a token is asked for: Azure SQL, Managed Instance and Arc-joined servers alike. */
export const SQL_SCOPE = "https://database.windows.net/.default";
/** A token is used while it has this much left past what it is needed for. */
export const TOKEN_MARGIN_MS = 5 * 60_000;
/** How long Entra has to answer. */
const TOKEN_TIMEOUT_MS = 10_000;
/** The largest certificate and key, as PEM, a binding takes (decision 0025 §2). */
export const MAX_CERTIFICATE_BYTES = 16 * 1024;

let authority = ENTRA_AUTHORITY;

/**
 * For the tests only: a stand-in for Entra's token service, in its shape. Left out, Entra's own.
 * Nothing an operator sets reads it.
 */
export function useEntraAuthorityForTests(url: string | undefined): void {
  authority = trimTrailingSlashes(url ?? ENTRA_AUTHORITY);
}

/** A service principal's sign-in, as the binding keeps it. */
export interface EntraSignIn {
  kind: "entra-secret" | "entra-certificate";
  tenantId: string;
  clientId: string;
}

/** A token for a database, and when it runs out (epoch milliseconds). */
export interface EntraToken {
  token: string;
  expiresAt: number;
}

const OPENSSL_PFX = "openssl pkcs12 -in app.pfx -out app.pem -nodes";
const OPENSSL_KEY = "openssl pkey -in key.pem -out key-unencrypted.pem";

/** A certificate given as PEM, read: what signs, and what the binding keeps of it. */
interface ReadCertificate {
  key: KeyObject;
  /** SHA-256 of the certificate, in hex: the binding's thumbprint. */
  thumbprint: string;
  /** As Entra's `x5t#S256` header has it. */
  x5t: string;
  notAfter: string;
}

/** The first PEM block of a label, found by position, not by a pattern: the text is the user's. */
function pemBlock(pem: string, label: string): string | undefined {
  const begin = `-----BEGIN ${label}-----`;
  const end = `-----END ${label}-----`;
  const start = pem.indexOf(begin);
  if (start < 0) return undefined;
  const stop = pem.indexOf(end, start + begin.length);
  if (stop < 0 || stop === start + begin.length) return undefined;
  return pem.slice(start, stop + end.length);
}

/**
 * Reads a certificate and its unencrypted private key, given as PEM (decision 0025 §2): refuses a
 * `.pfx`, a key with a password, a key that is not the certificate's, a key that is not RSA, and a
 * certificate that has run out, each in words that say what to do.
 */
export function readCertificate(pem: string, now = Date.now()): ReadCertificate {
  if (Buffer.byteLength(pem) > MAX_CERTIFICATE_BYTES)
    throw badRequest(
      `The certificate is larger than ${MAX_CERTIFICATE_BYTES / 1024} KB. Give the certificate and its private key alone, as PEM.`,
    );
  if (!pem.includes("-----BEGIN"))
    throw badRequest(
      `The certificate must be PEM text: the certificate and its private key. A .pfx file is turned into one with: ${OPENSSL_PFX}`,
    );
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type: 4,ENCRYPTED/.test(pem))
    throw badRequest(
      `The private key has a password, and Volvel takes it without one, sealed. Remove the password with: ${OPENSSL_KEY}`,
    );
  const certificateText = pemBlock(pem, "CERTIFICATE");
  const keyText =
    pemBlock(pem, "PRIVATE KEY") ??
    pemBlock(pem, "RSA PRIVATE KEY") ??
    pemBlock(pem, "EC PRIVATE KEY");
  if (!certificateText || !keyText)
    throw badRequest(
      `Give the certificate and its private key together, as PEM: both "BEGIN CERTIFICATE" and "BEGIN PRIVATE KEY". A .pfx file is turned into one with: ${OPENSSL_PFX}`,
    );
  let certificate: X509Certificate;
  let key: KeyObject;
  try {
    certificate = new X509Certificate(certificateText);
    key = createPrivateKey(keyText);
  } catch {
    throw badRequest("The certificate or its private key could not be read as PEM.");
  }
  if (key.asymmetricKeyType !== "rsa")
    throw badRequest(
      "The certificate's key is not an RSA key. Microsoft Entra ID takes RSA certificates for an app.",
    );
  if (!certificate.checkPrivateKey(key))
    throw badRequest(
      "The private key is not the certificate's own. Give the two that belong together.",
    );
  const notAfter = new Date(certificate.validTo);
  if (Number.isNaN(notAfter.getTime()) || notAfter.getTime() <= now)
    throw badRequest(
      `The certificate ran out on ${certificate.validTo}. Make a new one, and upload it to the app registration.`,
    );
  const digest = createHash("sha256").update(certificate.raw).digest();
  return {
    key,
    thumbprint: digest.toString("hex").toUpperCase(),
    x5t: digest.toString("base64url"),
    notAfter: notAfter.toISOString(),
  };
}

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

/**
 * The client assertion a certificate signs (RFC 7523): `PS256`, named by its SHA-256 thumbprint
 * (`x5t#S256`), for Entra's token address, good for ten minutes.
 */
export function clientAssertion(
  certificate: ReadCertificate,
  clientId: string,
  audience: string,
  now = Date.now(),
): string {
  const seconds = Math.floor(now / 1000);
  const header = base64url({ alg: "PS256", typ: "JWT", "x5t#S256": certificate.x5t });
  const claims = base64url({
    aud: audience,
    iss: clientId,
    sub: clientId,
    jti: randomUUID(),
    nbf: seconds,
    iat: seconds,
    exp: seconds + 600,
  });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: certificate.key,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 32,
  });
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

/** Entra's address for a tenant's tokens. */
export const tokenAddress = (tenantId: string) =>
  `${authority}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;

/** Entra's number for a refusal: its first `error_codes`, else the `AADSTS…` in its words. */
function refusalNumber(said: Record<string, unknown>): number | null {
  const codes = said.error_codes;
  if (Array.isArray(codes) && typeof codes[0] === "number") return codes[0];
  const found = /AADSTS(\d+)/.exec(String(said.error_description ?? ""));
  return found ? Number(found[1]) : null;
}

/**
 * Asks Entra for a token for the database, as the service principal: by its client secret, or by
 * an assertion its certificate signs. Throws `EntraRefused`, which `sourceProblem` says in words.
 */
export async function fetchEntraToken(
  signIn: EntraSignIn,
  secret: string | null,
  now = Date.now(),
): Promise<EntraToken> {
  if (!secret) throw new EntraRefused(null, "missing");
  const address = tokenAddress(signIn.tenantId);
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: signIn.clientId,
    scope: SQL_SCOPE,
  });
  if (signIn.kind === "entra-certificate") {
    let certificate: ReadCertificate;
    try {
      certificate = readCertificate(secret, now);
    } catch (error) {
      // Kept while it was good, and run out since.
      const notAfter = /ran out on (.+?)\./.exec((error as Error).message)?.[1];
      if (notAfter) throw new EntraRefused(null, "expired", new Date(notAfter).toISOString());
      throw error;
    }
    body.set("client_assertion_type", "urn:ietf:params:oauth:client-assertion-type:jwt-bearer");
    body.set("client_assertion", clientAssertion(certificate, signIn.clientId, address, now));
  } else {
    body.set("client_secret", secret);
  }
  let response: Awaited<ReturnType<typeof guardedFetch>>;
  try {
    response = await guardedFetch(address, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: body.toString(),
      // A redirect would carry the secret elsewhere: Entra's token address never redirects.
      redirect: "error",
      timeoutMs: TOKEN_TIMEOUT_MS,
    });
  } catch {
    throw new EntraRefused(null, "unreachable");
  }
  let said: Record<string, unknown> = {};
  try {
    said = (await response.json()) as Record<string, unknown>;
  } catch {
    // Not Entra's JSON: a proxy's page, or nothing.
  }
  if (!response.ok || typeof said.access_token !== "string") {
    const number = refusalNumber(said);
    throw new EntraRefused(
      number,
      number === null && response.status >= 500 ? "unreachable" : undefined,
    );
  }
  const seconds = Number(said.expires_in);
  return {
    token: said.access_token,
    // Entra says how long in seconds; an answer without it is taken as its shortest, ten minutes.
    expiresAt: now + (Number.isFinite(seconds) && seconds > 0 ? seconds : 600) * 1000,
  };
}

/** Tokens held, per binding, as the binding stood when each was fetched. */
const held = new Map<string, { stamp: string; token: EntraToken }>();
/** A request to Entra in progress, per binding as it stands: one at a time. */
const asking = new Map<string, Promise<EntraToken>>();

/**
 * A token for the binding `binding`, as it stands (`stamp`), with at least `needMs` plus five
 * minutes left: the one held, or a new one. A new one that lives less than that is given as it is,
 * with `short` (decision 0025 §4: a token-lifetime policy can make tokens shorter).
 */
export async function entraToken(
  binding: { id: string; stamp: string },
  signIn: EntraSignIn,
  secret: () => Promise<string | null>,
  needMs = 0,
): Promise<EntraToken & { short: boolean }> {
  const enough = (token: EntraToken) => token.expiresAt - Date.now() >= needMs + TOKEN_MARGIN_MS;
  const kept = held.get(binding.id);
  if (kept && kept.stamp === binding.stamp && enough(kept.token))
    return { ...kept.token, short: false };
  const key = `${binding.id}@${binding.stamp}`;
  let pending = asking.get(key);
  if (!pending) {
    pending = (async () => {
      const token = await fetchEntraToken(signIn, await secret());
      held.set(binding.id, { stamp: binding.stamp, token });
      return token;
    })().finally(() => asking.delete(key));
    asking.set(key, pending);
  }
  const token = await pending;
  return { ...token, short: !enough(token) };
}

/** The tokens held for a binding: what a failed task's message is cleaned of. */
export function heldEntraTokens(bindingId: string): string[] {
  const kept = held.get(bindingId);
  return kept ? [kept.token.token] : [];
}

/** Forgets the token held for a binding: it changed, or was removed. */
export function forgetEntraToken(bindingId: string): void {
  held.delete(bindingId);
}
