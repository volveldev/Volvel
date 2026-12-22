import { createHash, randomBytes } from "node:crypto";
import { isId, sql } from "@volvel/db";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyRequest } from "fastify";
import type { LockMode } from "./access-lock.js";
import type { Place } from "./apps/hosts.js";
import { appPrincipal } from "./apps/sessions.js";
import { APP_TOKEN_PREFIX, fromAppToken } from "./apps/tokens.js";
import { ANONYMOUS, type Principal, type Trx } from "./audit.js";
import { HttpError, unauthenticated } from "./errors.js";
import type { Kernel } from "./kernel.js";

export const API_KEY_PREFIX = "vxk_";

export function hashApiKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** A new API key. Only `hash` and `prefix` are stored. The token is shown once. */
export function generateApiKey() {
  const token = `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, prefix: token.slice(0, 12), hash: hashApiKey(token) };
}

/** What a key that is unknown, revoked, past its end or of a disabled account is answered. */
export const invalidKey = () => unauthenticated("The API key is not valid.");

async function fromApiKey(kernel: Kernel, token: string): Promise<Principal> {
  const key = await kernel.db
    .selectFrom("api_key")
    .selectAll()
    .where("token_hash", "=", hashApiKey(token))
    .executeTakeFirst();
  const now = new Date();
  if (!key || key.revoked_at || (key.expires_at && key.expires_at <= now)) {
    throw invalidKey();
  }
  // Recording every use would turn each read into a write. Once a minute is enough.
  if (!key.last_used_at || now.getTime() - key.last_used_at.getTime() > 60_000) {
    // Only a note: a database taking no writes must not refuse the key for it.
    await kernel.db
      .updateTable("api_key")
      .set({ last_used_at: now })
      .where("id", "=", key.id)
      .execute()
      .catch(() => {});
  }
  if (key.owner_type === "member") {
    const member = await kernel.db
      .selectFrom("member")
      .select(["id", "name", "email", "disabled_at"])
      .where("id", "=", key.owner_id)
      .executeTakeFirst();
    // A key outlives a session, so a disabled member's keys are refused here.
    if (!member || member.disabled_at) throw invalidKey();
    return {
      type: "member",
      id: member.id,
      name: member.name,
      email: member.email,
      apiKeyId: key.id,
    };
  }
  const account = await kernel.db
    .selectFrom("service_account")
    .select(["id", "name", "tenant_id", "disabled_at"])
    .where("id", "=", key.owner_id)
    .executeTakeFirst();
  // An account turned off holds nothing: none of its keys works (#36).
  if (!account || account.disabled_at) throw invalidKey();
  return {
    type: "service_account",
    id: account.id,
    name: account.name,
    // An account of the instance has no tenant (#36).
    ...(account.tenant_id ? { tenantId: account.tenant_id } : {}),
    apiKeyId: key.id,
  };
}

/**
 * Whether the caller of a request still stands, asked inside the transaction of its write: the
 * key or the console session it came with has not ended, and the account behind it is not turned
 * off. `accountOnly` asks for the account alone, for work that goes on after its request was
 * answered.
 *
 * It locks the rows it reads until the transaction ends, so a revocation, a sign-out or a
 * disabled account either came first and is seen, or waits for the commit. The account's row is
 * locked before the key's or the session's, in that order everywhere (`holdAccount`).
 *
 * An app sign-in and an app token do not stand: neither lets in a write that asks this
 * (`HELD_AGAIN` holds no kind an app gives).
 */
export async function callerStands(
  trx: Trx,
  principal: Principal,
  mode: LockMode,
  accountOnly = false,
): Promise<boolean> {
  if (principal.type !== "member" && principal.type !== "service_account") return false;
  const lock = mode === "exclusive" ? sql`for update` : sql`for share`;
  const account = principal.type === "member" ? sql`member account` : sql`service_account account`;
  const enabled = sql`account.id = ${principal.id} and account.disabled_at is null`;
  // The time now, not when the transaction began: it may have waited since.
  const query = accountOnly
    ? sql`select 1 from ${account} where ${enabled} ${lock}`
    : principal.apiKeyId !== undefined
      ? sql`
          select 1 from ${account}
          join api_key k on k.owner_type = ${principal.type} and k.owner_id = account.id
          where ${enabled} and k.id = ${principal.apiKeyId} and k.revoked_at is null
            and (k.expires_at is null or k.expires_at > clock_timestamp())
          ${lock} of account, k`
      : principal.memberSessionId !== undefined && principal.appTenantId === undefined
        ? sql`
            select 1 from ${account}
            join member_session s on s.member_id = account.id
            where ${enabled} and s.id = ${principal.memberSessionId}
              and s.expires_at > clock_timestamp()
            ${lock} of account, s`
        : undefined;
  return query !== undefined && (await query.execute(trx)).rows.length > 0;
}

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * A browser sends cookies by itself, also when another site makes it send the
 * request. So a change that arrives with a cookie must come from a page of this
 * instance: from the address it was sent to, or from the instance's own.
 */
function refuseCrossSite(kernel: Kernel, request: FastifyRequest, place: Place): void {
  if (READS.has(request.method)) return;
  const origin = request.headers.origin;
  if (origin === undefined) return;
  // The instance may be reached by a name other than its configured one, so both count
  // there. At an app's address only that address does: not even the console's.
  const allowed =
    place.kind === "main"
      ? [kernel.hosts.originOf(request), kernel.hosts.mainOrigin]
      : [kernel.hosts.originOf(request)];
  if (!allowed.includes(origin)) {
    throw new HttpError(403, "cross_site", "This request came from another site.");
  }
}

/**
 * Works out who is calling: an API key, an app's token, a member's session, a sign-in to a
 * tenant's apps, or nobody.
 *
 * A member's session counts only at the instance's own address. At an app's
 * address a person is known by a sign-in to that tenant's apps and nothing else.
 * `tenantId` is the tenant the request is about, when it is about one.
 */
export async function resolvePrincipal(
  kernel: Kernel,
  request: FastifyRequest,
  tenantId?: string,
): Promise<Principal> {
  const authorization = request.headers.authorization;
  if (authorization) {
    const [scheme, token] = authorization.split(" ");
    if (scheme?.toLowerCase() === "bearer" && token?.startsWith(APP_TOKEN_PREFIX)) {
      return fromAppToken(kernel, request, token);
    }
    if (scheme?.toLowerCase() !== "bearer" || !token?.startsWith(API_KEY_PREFIX)) {
      throw unauthenticated("The Authorization header must be: Bearer <api key>.");
    }
    return fromApiKey(kernel, token);
  }
  if (!request.headers.cookie) return ANONYMOUS;
  // A page with no origin of its own, such as an app written as code, which is served
  // sandboxed. Its browser sends it no cookie; one that arrives anyway is not its to use.
  if (request.headers.origin === "null") return ANONYMOUS;
  const place = await kernel.hosts.place(request);
  if (place.kind === "main") {
    const session = await kernel.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });
    // A member's sessions are ended when the account is disabled. One made since, by a
    // password that still works, is no way in either.
    const disabled =
      session &&
      (
        await kernel.db
          .selectFrom("member")
          .select("disabled_at")
          .where("id", "=", session.user.id)
          .executeTakeFirst()
      )?.disabled_at;
    if (session && !disabled) {
      refuseCrossSite(kernel, request, place);
      return {
        type: "member",
        id: session.user.id,
        name: session.user.name,
        email: session.user.email,
        viaCookie: true,
        memberSessionId: session.session.id,
      };
    }
  }
  const tenant = tenantId ?? (place.kind === "domain" ? place.domain.tenantId : undefined);
  if (tenant !== undefined && isId(tenant)) {
    const principal = await appPrincipal(kernel, request, tenant);
    if (principal) {
      refuseCrossSite(kernel, request, place);
      return principal;
    }
  }
  return ANONYMOUS;
}
