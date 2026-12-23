import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { isId } from "@volvel/db";
import {
  buildSearchIndex,
  type DocsApp,
  loadSearchIndex,
  type ResourceLike,
  urlOf,
} from "@volvel/docs-engine";
import {
  changelogFeed,
  DOCS_ASSET_PATH,
  docPage,
  docsAsset,
  notFoundPage,
  pageAt,
  pageMarkdown,
  type SiteView,
  searchAnswer,
  searchPage,
} from "@volvel/docs-site";
import {
  APP_POLICY,
  CODE_APP_FILE_POLICY,
  CODE_APP_POLICY,
  docsPictureType,
  keyOf,
  readFormAnswer,
  WIDGET_POLICY,
} from "@volvel/manifest";
import { trimTrailingSlashes } from "@volvel/markup/slashes";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MIN_PASSWORD_LENGTH } from "../../config.js";
import { ANONYMOUS, type Db, type Principal, writeAudit } from "../audit.js";
import { check } from "../authorize.js";
import { describeTable, insertRows, withData } from "../data/rows.js";
import { describer } from "../docs/describe.js";
import { buildDocs, consoleDirectory, PRODUCT_CLASHES, productNames } from "../docs/product.js";
import { withWords, wordsFor } from "../docs/words.js";
import { workingDocs } from "../docs/working.js";
import {
  checkEndUserPassword,
  createEndUser,
  createRequestedResetToken,
  endUserIdentity,
  proveWithToken,
  readPasswordToken,
  readProofToken,
  sendProofLink,
  setPasswordWithToken,
  signUpAllowed,
} from "../endusers.js";
import { HttpError } from "../errors.js";
import { loadBundle } from "../execution/bundles.js";
import { FORM_CHANGED, findForm, SendAgain, submitForm } from "../execution/triggers.js";
import type { Kernel } from "../kernel.js";
import { logoAddress, logoVersion } from "../logo.js";
import { resolvePrincipal } from "../principal.js";
import { pathNow } from "../resolve.js";
import { ownPath } from "../return-path.js";
import { answer, begin, finish, stateCookie } from "../sso/flow.js";
import { endUserPasswordRefusedBy, SsoRefusal } from "../sso/people.js";
import {
  addressesOf,
  findProvider,
  isLive,
  isSaml,
  listProviders,
  openSecrets,
} from "../sso/providers.js";
import { samlMetadata } from "../sso/saml.js";
import { appBasePath, domainUrl, portalPath, portalUrl } from "./address.js";
import { APP_SHIM_JS, APP_SHIM_PATH } from "./app-shim.js";
import { appFiles, readAsset } from "./assets.js";
import { DOCS_POLICY, docsKept, docsOf } from "./docs.js";
import { answersWithoutField, type FormAnswer } from "./form-answers.js";
import { hostnameOf, type Place } from "./hosts.js";
import { isStaticFile, Limiter, MemoryLimiter } from "./limit.js";
import {
  forgotPage,
  formPage,
  formSignInPage,
  homePage,
  injectContext,
  messagePage,
  type Notice,
  type PageFrame,
  PLAIN_THEME_PATH,
  PORTAL_CSS,
  provePage,
  setPasswordPage,
  signInPage,
  signUpPage,
  withReturn,
} from "./pages.js";
import { SANDBOX_CORS_HEADERS } from "./sandbox-cors.js";
import { sendPage as html } from "./send-page.js";
import { actorOf, readCookie, signInEndUser, signOutOfApps } from "./sessions.js";
import { DEFAULT_THEME, themeCss } from "./theme.js";
import { tokenFor } from "./tokens.js";

interface Tenant {
  id: string;
  slug: string;
  name: string;
}

/** Which pages a reader said whether they helped: short marks of them, kept in their own browser. */
const VOTE_COOKIE = "vd_said";

/**
 * A file whose name carries a hash of its content never changes, so a browser may keep it.
 * The platform knows the file's SHA-256, so a name is trusted when it holds the start of
 * that digest, or has the shape a build tool gives (`-` or `.`, then exactly eight letters,
 * digits, `-` or `_`, with at least one digit or capital, then the extension). A long word
 * such as `logo-horizontal.svg` is not a hash: it can change at the next deploy.
 */
const BUILD_HASH = /[-.]([A-Za-z0-9_-]{8})\.[A-Za-z0-9]+$/;
export function isHashedName(path: string, sha256: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name.toLowerCase().includes(sha256.slice(0, 8).toLowerCase())) return true;
  const hash = BUILD_HASH.exec(name)?.[1];
  return hash !== undefined && /[0-9A-Z]/.test(hash);
}
/**
 * The name an app's files are served under without a sign-in: a hash of every file's path and
 * content, so that it changes whenever any file does, and the files under it never change.
 */
export function appFilesName(files: ReadonlyMap<string, { sha256: string }>): string {
  const listed = [...files.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([path, file]) => `${path}\0${file.sha256}\n`)
    .join("");
  return createHash("sha256").update(listed).digest("hex").slice(0, 32);
}

/** Where an app's files are served by that name: `/_apps/<tenant>/<workspace>/<name>/`. */
export const appFilesBase = (tenantId: string, workspaceId: string, name: string) =>
  `/_apps/${tenantId}/${workspaceId}/${name}/`;

/** How many of a workspace's latest bundles an app's files are looked for in: a page opened before a deploy still loads what it asks for after. */
const FILES_KEPT_BUNDLES = 5;

/** An HTML file of an app written as code is a page of it, served with the app's sign-in. */
const isHtmlFile = (file: string) => /\.html?$/i.test(file);

const MAX_FORM_BYTES = 16 * 1024;
/** A SAML answer is a signed document with certificates in it, in a form. */
const MAX_SAML_BYTES = 512 * 1024;

async function readForm(
  raw: IncomingMessage,
  limit = MAX_FORM_BYTES,
): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of raw) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "payload_too_large", "The form is too large.");
    chunks.push(chunk as Buffer);
  }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
}

/** A place to send someone back to. Only a path on this same address is accepted. */
function safeReturn(raw: string | undefined | null): string | undefined {
  const path = ownPath(raw);
  return path !== undefined && path.length <= 2000 ? path : undefined;
}

/**
 * The app and the file of a draft preview's address: `<app>/_draft/<file>`, or `_draft/<file>` at
 * a hostname that names the app. Nothing for another address, or one with a line break. Found with
 * `indexOf`, linear in the length of the address.
 */
export function draftPreview(
  rest: string,
  fixedApp?: string,
): { app: string; file: string } | undefined {
  if (/[\n\r\u2028\u2029]/.test(rest)) return undefined;
  const MARK = "_draft";
  const fileAfter = (end: number) =>
    end === rest.length ? "" : rest[end] === "/" ? rest.slice(end + 1) : undefined;
  if (fixedApp !== undefined) {
    if (!rest.startsWith(MARK)) return undefined;
    const file = fileAfter(MARK.length);
    return file === undefined ? undefined : { app: fixedApp, file };
  }
  for (let at = rest.indexOf(`/${MARK}`, 1); at !== -1; at = rest.indexOf(`/${MARK}`, at + 1)) {
    const file = fileAfter(at + 1 + MARK.length);
    if (file !== undefined) return { app: rest.slice(0, at), file };
  }
  return undefined;
}

function decodeSegments(path: string): string[] | null {
  try {
    return path.split("/").map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
}

/** What a file of a widget is served as, by its extension: a page and a script. */
const WIDGET_FILE_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

const widgetFileType = (file: string) => {
  const extension = file.slice(file.lastIndexOf("."));
  return Object.hasOwn(WIDGET_FILE_TYPES, extension)
    ? (WIDGET_FILE_TYPES[extension] as string)
    : "text/plain; charset=utf-8";
};

/**
 * Serves everything that is not the API and not the console: apps, at each
 * kind of address, and the platform's own sign-in pages for them.
 *
 * It runs before routing, because what an address means depends on the name
 * the request came to. At a hostname a tenant registered, every path belongs
 * to that tenant's app, including paths the console also has.
 */
/** The bundles and apps whose clashes with the product's names were already said in the log. */
const clashesSaid = new Set<string>();

/**
 * A page that took a name the product's help has since it was deployed drops it from the
 * site without a word. Said once in the log for each bundle, so someone looking for the
 * cause is told.
 */
function warnOfClashes(
  kernel: Kernel,
  bundleId: string,
  app: string,
  issues: readonly { path: string; code: string }[],
) {
  const clashes = issues.filter((issue) => PRODUCT_CLASHES.includes(issue.code));
  const key = `${bundleId}:${app}`;
  if (clashes.length === 0 || clashesSaid.has(key)) return;
  clashesSaid.add(key);
  if (clashesSaid.size > 500) clashesSaid.delete(clashesSaid.values().next().value as string);
  kernel.log.warn(
    { bundleId, app, pages: [...new Set(clashes.map((issue) => issue.path))] },
    "pages of a docs app take names the product's help has, so the site leaves them out",
  );
}

export function installFrontDoor(app: FastifyInstance, kernel: Kernel): void {
  const { db } = kernel;
  /** How often someone who is not signed in may ask for pages and files, and send forms. */
  const guestPages = new Limiter(db, "guest-pages", 600, 60);
  /** Files that are only sent: counted here, in this process, not in the database. */
  const guestFiles = new MemoryLimiter(1200, 60);
  const forms = new Limiter(db, "forms", 20, 60);
  /** Readers' answers to whether a page helped: a reader answers a few at most in a minute. */
  const votes = new Limiter(db, "votes", 30, 60);

  const tenantBy = (column: "slug" | "id", value: string) =>
    db
      .selectFrom("tenant")
      .select(["id", "slug", "name"])
      .where(column, "=", value)
      .executeTakeFirst();

  async function frame(tenant: Tenant, workspaceId?: string): Promise<PageFrame> {
    const portal = await db
      .selectFrom("tenant_portal")
      .select(["logo_key", "icons"])
      .where("tenant_id", "=", tenant.id)
      .executeTakeFirst();
    const base = `/api/v1/tenants/${tenant.id}`;
    return {
      tenantName: tenant.name,
      themeHref: workspaceId ? `${base}/workspaces/${workspaceId}/theme.css` : `${base}/theme.css`,
      logoHref: logoAddress(`${base}/portal/logo`, portal?.logo_key),
      logoVersion: logoVersion(portal?.logo_key),
      // The tenant's own icons, when its logo gave it any.
      iconsHref:
        portal?.icons && Object.keys(portal.icons).length > 0 ? `${base}/portal/icons` : undefined,
    };
  }

  /** What the portal's sign-in pages answer past their limit: why, what to do in a minute (`then`), and a way back. */
  const tooManyTries = (
    reply: FastifyReply,
    look: PageFrame,
    then: string,
    link: { href: string; label: string } | undefined,
  ) =>
    html(
      reply,
      429,
      messagePage(look, {
        title: "Too many tries",
        text: `The sign-in pages were used too many times from your network in one minute. Wait one minute, then ${then}.`,
        ...(link ? { link } : {}),
      }),
    );
  const plain = (reply: FastifyReply, status: number, text: string) =>
    reply
      .code(status)
      .header("content-type", "text/plain; charset=utf-8")
      .header("x-content-type-options", "nosniff")
      .send(`${text}\n`);
  const redirect = (reply: FastifyReply, to: string, status = 303) =>
    reply.code(status).header("location", to).header("cache-control", "no-store").send();

  const drawings = new Map<string, { body: Buffer; encoding?: string } | undefined>();
  /**
   * The diagram script, read once from the console's files, compressed as asked when a
   * compressed copy is there. Nothing when the console was not built.
   */
  const diagramsScript = (encoding: "br" | "gzip" | undefined) => {
    const key = encoding ?? "identity";
    if (drawings.has(key)) return drawings.get(key);
    const directory = consoleDirectory(kernel.config);
    const file = directory ? join(directory, "_platform", "diagrams.js") : undefined;
    let found: { body: Buffer; encoding?: string } | undefined;
    if (file && existsSync(file)) {
      const packed = encoding ? `${file}.${encoding === "br" ? "br" : "gz"}` : undefined;
      found =
        packed && existsSync(packed)
          ? { body: readFileSync(packed), encoding: encoding as string }
          : { body: readFileSync(file) };
    }
    drawings.set(key, found);
    return found;
  };

  /** A form must come from a page of the address it is sent to. */
  const ownForm = (request: FastifyRequest) => {
    const origin = request.headers.origin;
    return origin === undefined || origin === kernel.hosts.originOf(request);
  };

  const who = (principal: Principal) => principal.email ?? principal.name ?? "a service account";

  // ----- The sign-in pages -----

  async function portal(
    request: FastifyRequest,
    reply: FastifyReply,
    place: Place,
    tenant: Tenant,
    sub: string,
    query: URLSearchParams,
  ) {
    const base = portalPath(place, tenant.slug);
    const home = place.kind === "domain" ? "/" : `${base}/`;
    // The portal's whole address, for a link that goes by mail.
    const portalAddress = () =>
      portalUrl(kernel, tenant.slug, place.kind === "domain" ? place.domain.hostname : undefined);
    const look = await frame(tenant);
    const isPost = request.method === "POST";
    const sso = /^\/sso\/([0-9a-f-]{36})\/(start|callback|acs|finish|metadata)$/.exec(sub);
    if (sso) {
      return singleSignOn(request, reply, place, tenant, {
        base,
        home,
        look,
        id: sso[1] as string,
        step: sso[2] as string,
        query,
      });
    }
    if (isPost) {
      if (!ownForm(request)) return plain(reply, 403, "This form was sent from another site.");
      if (!(await forms.allow(`${request.ip} ${tenant.id}`))) {
        // A page that opens by its address is offered again. A mailed link's page is not: its
        // token was in the form, so the person opens the link once more.
        const again = ["/sign-in", "/sign-up", "/forgot"].includes(sub)
          ? `${base}${sub}`
          : undefined;
        const mailed = sub === "/set-password" || sub === "/prove";
        return tooManyTries(
          reply,
          look,
          mailed ? "open your link again" : "try again",
          again ? { href: again, label: "Try again" } : undefined,
        );
      }
    }
    const form = isPost ? await readForm(request.raw) : {};
    const back = safeReturn(isPost ? form.return : query.get("return"));
    const signUp = await signUpAllowed(db, tenant.id);

    if (sub === "" || sub === "/") {
      if (place.kind === "domain" && place.domain.appPath !== "") return redirect(reply, "/");
      const principal = await resolvePrincipal(kernel, request, tenant.id);
      const apps =
        principal.type === "anonymous" ? [] : await openableApps(place, tenant, principal);
      return html(
        reply,
        200,
        homePage(look, {
          portal: base,
          who: principal.type === "anonymous" ? undefined : who(principal),
          apps,
        }),
      );
    }

    if (sub === "/sign-in") {
      const providers = (await listProviders(db, tenant.id)).filter(
        (provider) => provider.audience === "end_users" && isLive(provider),
      );
      // Required of everyone, so there is no password to ask for.
      const password = (await endUserPasswordRefusedBy(db, tenant.id, "")) === undefined;
      const at = { portal: base, back, signUp, providers, password };
      if (!isPost) return html(reply, 200, signInPage(look, at));
      const required = await endUserPasswordRefusedBy(db, tenant.id, form.email ?? "");
      if (required) {
        await writeAudit(db, actorOf(request, ANONYMOUS), {
          action: "sso.password_refused",
          targetType: "identity_provider",
          targetId: required.id,
          tenantId: tenant.id,
          details: {
            identityProvider: required.name,
            email: (form.email ?? "").trim().toLowerCase(),
          },
        });
        return html(
          reply,
          403,
          signInPage(
            look,
            { ...at, email: form.email ?? "" },
            {
              kind: "danger",
              text: `Sign in with ${required.name}. Passwords are turned off for your account.`,
            },
          ),
        );
      }
      const user = await checkEndUserPassword(
        kernel,
        tenant.id,
        form.email ?? "",
        form.password ?? "",
      );
      if (!user) {
        return html(
          reply,
          401,
          signInPage(
            look,
            { ...at, email: form.email ?? "" },
            { kind: "danger", text: "The email or the password is not right." },
          ),
        );
      }
      if (user.awaiting_proof) {
        // The right password, and the mailed link not used: a new one goes, in case it was lost.
        const sent = await sendProofLink(kernel, tenant, user, portalAddress());
        return html(
          reply,
          403,
          signInPage(
            look,
            { ...at, email: form.email ?? "" },
            {
              kind: "danger",
              text: sent
                ? `Your email address is not proved yet. A new link has gone to ${user.email}: open it to finish making your account.`
                : `Your email address is not proved yet, and a new link could not be sent. Try again in a few minutes.`,
            },
          ),
        );
      }
      await signInEndUser(kernel, request, reply, tenant.id, user.id);
      return redirect(reply, back ?? home);
    }

    if (sub === "/sign-up") {
      if (!signUp) return html(reply, 404, messagePage(look, NO_SIGN_UP(base)));
      const at = { portal: base, back, minPassword: MIN_PASSWORD_LENGTH };
      if (!isPost) return html(reply, 200, signUpPage(look, at));
      try {
        const required = await endUserPasswordRefusedBy(db, tenant.id, form.email ?? "");
        if (required) {
          throw new HttpError(
            403,
            "sso_required",
            `Sign in with ${required.name}. Passwords are turned off for this email address.`,
          );
        }
        // Where mail is sent, the address is proved before anyone signs in as it (#31).
        const proving = kernel.mail.configured;
        const user = await db.transaction().execute((trx) =>
          createEndUser(
            kernel,
            trx,
            (input) => writeAudit(trx, actorOf(request, ANONYMOUS), input),
            {
              tenantId: tenant.id,
              email: form.email ?? "",
              password: form.password ?? "",
              awaitingProof: proving,
              ...(form.name ? { name: form.name } : {}),
            },
            "signed_up",
          ),
        );
        if (proving) {
          const sent = await sendProofLink(kernel, tenant, user, portalAddress());
          return html(
            reply,
            200,
            messagePage(look, {
              title: "Check your email",
              text: sent
                ? `A link has gone to ${user.email}. Open it to finish making your account and sign in. It works for two days.`
                : `Your account is made, but the link to ${user.email} could not be sent. Sign in in a few minutes and a new one will go.`,
              link: { href: withReturn(`${base}/sign-in`, back), label: "Sign in" },
            }),
          );
        }
        await signInEndUser(kernel, request, reply, tenant.id, user.id);
        return redirect(reply, back ?? home);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        return html(
          reply,
          error.statusCode,
          signUpPage(
            look,
            { ...at, email: form.email ?? "", name: form.name ?? "" },
            {
              kind: "danger",
              text:
                error.statusCode === 409
                  ? "That email already has an account. Sign in, or ask for a new password."
                  : error.message,
            },
          ),
        );
      }
    }

    if (sub === "/prove") {
      const token = (isPost ? form.token : query.get("token")) ?? "";
      const proving = token === "" ? undefined : await readProofToken(db, tenant.id, token);
      if (!proving) return html(reply, 410, messagePage(look, PROOF_EXPIRED(base)));
      const at = { portal: base, token, email: proving.email };
      if (!isPost) return html(reply, 200, provePage(look, at));
      try {
        const user = await db.transaction().execute((trx) =>
          proveWithToken(trx, (input) => writeAudit(trx, actorOf(request, ANONYMOUS), input), {
            tenantId: tenant.id,
            token,
          }),
        );
        await signInEndUser(kernel, request, reply, tenant.id, user.id);
        return redirect(reply, home);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        if (error.statusCode === 410)
          return html(reply, 410, messagePage(look, PROOF_EXPIRED(base)));
        return html(
          reply,
          error.statusCode,
          provePage(look, at, { kind: "danger", text: error.message }),
        );
      }
    }

    if (sub === "/set-password") {
      const token = (isPost ? form.token : query.get("token")) ?? "";
      const invited = token === "" ? undefined : await readPasswordToken(db, tenant.id, token);
      if (!invited) return html(reply, 410, messagePage(look, LINK_EXPIRED(base)));
      const at = {
        portal: base,
        token,
        email: invited.email,
        invitation: invited.purpose === "invite",
        minPassword: MIN_PASSWORD_LENGTH,
      };
      // Where single sign-on is required of them a password would be no use: they are sent to it.
      const required = await endUserPasswordRefusedBy(db, tenant.id, invited.email);
      if (required) {
        return html(
          reply,
          isPost ? 403 : 200,
          messagePage(look, {
            title: `Sign in with ${required.name}`,
            text: `${invited.email} signs in here with ${required.name}. There is no password to choose.`,
            link: {
              href: `${base}/sso/${required.id}/start`,
              label: `Sign in with ${required.name}`,
            },
          }),
        );
      }
      if (!isPost) return html(reply, 200, setPasswordPage(look, at));
      try {
        const user = await db
          .transaction()
          .execute((trx) =>
            setPasswordWithToken(
              kernel,
              trx,
              (input) => writeAudit(trx, actorOf(request, ANONYMOUS), input),
              { tenantId: tenant.id, token, password: form.password ?? "" },
            ),
          );
        await signInEndUser(kernel, request, reply, tenant.id, user.id);
        return redirect(reply, home);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        if (error.statusCode === 410)
          return html(reply, 410, messagePage(look, LINK_EXPIRED(base)));
        return html(
          reply,
          error.statusCode,
          setPasswordPage(look, at, { kind: "danger", text: error.message }),
        );
      }
    }

    if (sub === "/forgot") {
      const mail = kernel.mail.configured;
      if (!isPost || !mail) return html(reply, 200, forgotPage(look, { portal: base, mail }));
      const email = (form.email ?? "").trim().toLowerCase();
      const user = await db
        .selectFrom("end_user")
        .select(["id", "email"])
        .where("tenant_id", "=", tenant.id)
        .where("email", "=", email)
        .where("disabled_at", "is", null)
        .executeTakeFirst();
      if (user) {
        const made = await db.transaction().execute(async (trx) => {
          const token = await createRequestedResetToken(trx, {
            id: user.id,
            tenantId: tenant.id,
          });
          if (!token) return undefined;
          await writeAudit(trx, actorOf(request, ANONYMOUS), {
            action: "end_user.reset_requested",
            targetType: "end_user",
            targetId: user.id,
            tenantId: tenant.id,
          });
          return token;
        });
        const address = portalUrl(
          kernel,
          tenant.slug,
          place.kind === "domain" ? place.domain.hostname : undefined,
        );
        // Not awaited: how long sending takes must not tell an account from none.
        if (made)
          void kernel.mail.send({
            to: user.email,
            subject: `Reset your password at ${tenant.name}`,
            text: `Open this link to choose a new password for your account at ${tenant.name}:\n${address}/set-password?token=${made.token}\n\nThe link works once, until ${made.expiresAt.toUTCString()}. If you did not ask for it, you can ignore this message.\n`,
          });
      }
      return html(
        reply,
        200,
        forgotPage(
          look,
          { portal: base, mail },
          { kind: "success", text: "If that email has an account, a link is on its way." },
        ),
      );
    }

    const formAt = /^\/forms\/(vxf_[A-Za-z0-9_-]{10,80})$/.exec(sub);
    if (formAt) {
      const found = await findForm(kernel, tenant.id, formAt[1] as string);
      const notHere = (answers: FormAnswer[]) =>
        html(
          reply,
          404,
          messagePage(look, {
            title: "This form is not here",
            text: "The address may be wrong, or the form may have been taken down.",
            answers,
          }),
        );
      if (!found) return notHere(answersWithoutField(form));
      const { form: asked } = found;
      const own = await frame(tenant, found.state.workspace_id);
      const action = `${base}/forms/${formAt[1]}`;
      const signIn = `${base}/sign-in?return=${encodeURIComponent(action)}`;
      // The sign-in takes the person away from the page, and their answers with it: said before.
      const signInFirst = (answers: FormAnswer[]) =>
        answers.length === 0
          ? redirect(reply, signIn)
          : html(reply, 401, formSignInPage(look, { signIn, answers }));
      let by: { type: string; id: string } | undefined;
      if (asked.access === "signed_in") {
        const principal = await resolvePrincipal(kernel, request, tenant.id);
        if (principal.type === "anonymous" || !principal.id) {
          return signInFirst(answersWithoutField(form));
        }
        by = { type: principal.type, id: principal.id };
      }
      if (found.paused) {
        return html(
          reply,
          503,
          messagePage(own, {
            title: asked.title,
            text: "This form is not taking answers at the moment. Try again later.",
            answers: answersWithoutField(form, undefined, asked),
          }),
        );
      }
      if (!isPost) {
        return html(reply, 200, formPage(own, { action, form: asked, key: randomUUID() }));
      }
      const thanks = () =>
        html(
          reply,
          200,
          messagePage(own, {
            title: asked.title,
            text: asked.success ?? "Thank you. Your answer was sent.",
          }),
        );
      // A field no person sees was filled in. Whatever sent this is told it worked, and nothing starts.
      if ((form.website ?? "") !== "") return thanks();
      const ours = /^[0-9a-f-]{36}$/.test(form.key ?? "");
      const key = ours ? (form.key as string) : randomUUID();
      const { input, problems } = readFormAnswer(asked, form);
      const again = (text: string, status = 400, now = asked) =>
        html(
          reply,
          status,
          formPage(
            own,
            {
              action,
              form: now,
              key,
              sent: form,
              problems: now === asked ? problems : readFormAnswer(now, form).problems,
              left: answersWithoutField(form, now, asked),
            },
            { kind: "danger", text },
          ),
        );
      // A deploy changed the form while the page was open: what was written in a field that is gone
      // would be lost. What only does not fit its field is said there. A program sends no key of a
      // page, and what it sends beside the fields is left out.
      if (ours && answersWithoutField(form, asked).some((one) => !(one.name in problems)))
        return again(FORM_CHANGED, 409);
      if (Object.keys(problems).length > 0) return again("Some answers need another look.");
      try {
        await submitForm(kernel, found, input, by, key);
      } catch (error) {
        if (error instanceof SendAgain) {
          if (error.statusCode !== 409) return again(error.message, error.statusCode);
          // It changed while it was sent: the person goes on with the form as it is now.
          const now = await findForm(kernel, tenant.id, formAt[1] as string);
          if (!now) return notHere(answersWithoutField(form, undefined, asked));
          // What a form asks that now needs a sign-in is not shown without one.
          if (now.form.access === "signed_in" && !by)
            return signInFirst(answersWithoutField(form, undefined, asked));
          return again(error.message, error.statusCode, now.form);
        }
        if (!(error instanceof HttpError)) throw error;
        kernel.log.warn(
          { form: found.state.path, reason: error.message },
          "a form's answer could not start what the form starts",
        );
        return again("This could not be sent. Try again later.", 502);
      }
      return thanks();
    }

    if (sub === "/sign-out" && isPost) {
      const principal = await resolvePrincipal(kernel, request, tenant.id);
      await signOutOfApps(db, request, reply, tenant.id, actorOf(request, principal));
      return redirect(reply, `${base}/sign-in`);
    }

    if (sub === "/staff" && !isPost) {
      if (place.kind === "main") {
        const principal = await resolvePrincipal(kernel, request, tenant.id);
        if (principal.type === "member") return redirect(reply, back ?? home);
        // The console signs a member in, then sends them back here.
        return redirect(reply, `/?return=${encodeURIComponent(back ?? home)}`);
      }
      const handoff = new URL("/api/v1/app-handoffs/start", kernel.hosts.mainOrigin);
      handoff.searchParams.set("tenant", tenant.id);
      handoff.searchParams.set("to", kernel.hosts.originOf(request));
      handoff.searchParams.set("return", back ?? home);
      return redirect(reply, handoff.toString());
    }

    return html(reply, 404, messagePage(look, NOT_FOUND(home)));
  }

  // ----- Single sign-on for end users -----

  const starts = new Limiter(db, "sso-starts", 30, 60);
  /** Many people of one organization share an address, so this is generous. It is there to stop a flood. */
  const answers = new Limiter(db, "sso-answers", 300, 60);

  /**
   * An end user's single sign-on. It begins and ends at the address the person
   * is at, which may be a hostname the tenant registered. The provider answers
   * at one address only, the instance's own for apps, so that a provider is
   * given one address however many hostnames a tenant has.
   */
  async function singleSignOn(
    request: FastifyRequest,
    reply: FastifyReply,
    place: Place,
    tenant: Tenant,
    at: {
      base: string;
      home: string;
      look: PageFrame;
      id: string;
      step: string;
      query: URLSearchParams;
    },
  ) {
    const { look } = at;
    const isPost = request.method === "POST";
    const missing = () => html(reply, 404, messagePage(look, NOT_FOUND(at.home)));
    const provider = await findProvider(db, at.id, tenant.id);
    if (provider?.audience !== "end_users") return missing();
    const actor = actorOf(request, ANONYMOUS);
    const here = portalUrl(
      kernel,
      tenant.slug,
      place.kind === "domain" ? place.domain.hostname : undefined,
    );
    const canonical = portalUrl(kernel, tenant.slug);
    const refusedPage = (refusal: SsoRefusal) =>
      html(
        reply,
        403,
        messagePage(look, {
          title: "You could not be signed in",
          text: refusal.message,
          link: { href: `${at.base}/sign-in`, label: "Back to sign-in" },
        }),
      );
    const cookie = (name: string, value: string, maxAge: number) =>
      [
        `${name}=${value}`,
        "Path=/",
        "HttpOnly",
        "SameSite=Lax",
        `Max-Age=${maxAge}`,
        ...(request.protocol === "https" ? ["Secure"] : []),
      ].join("; ");

    if (at.step === "start" && !isPost) {
      if (!(await starts.allow(`${request.ip} ${tenant.id}`))) {
        return tooManyTries(reply, look, "sign in again", {
          href: `${at.base}/sign-in`,
          label: "Back to sign-in",
        });
      }
      try {
        const back = safeReturn(at.query.get("return"));
        const began = await begin(kernel, provider, {
          purpose: "sign_in",
          base: here,
          ...(back ? { returnTo: back } : {}),
        });
        reply.header("set-cookie", cookie(began.cookie.name, began.cookie.value, 600));
        return redirect(reply, began.url, 302);
      } catch (error) {
        if (!(error instanceof SsoRefusal)) throw error;
        await writeAudit(db, actor, {
          action: "sso.refused",
          targetType: "identity_provider",
          targetId: provider.id,
          tenantId: tenant.id,
          details: {
            identityProvider: provider.name,
            reason: error.reason,
            message: error.message,
          },
        });
        return refusedPage(error);
      }
    }

    if (at.step === "metadata" && !isPost) {
      if (!isSaml(provider)) return missing();
      return reply
        .code(200)
        .header("content-type", "application/samlmetadata+xml; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .send(
          samlMetadata(
            provider,
            await openSecrets(kernel, db, provider),
            addressesOf(kernel, provider, tenant.slug),
          ),
        );
    }

    if ((at.step === "callback" && !isPost) || (at.step === "acs" && isPost)) {
      // The provider was given the instance's own address for apps, and answers nowhere else.
      if (place.kind === "domain") return missing();
      if (!(await answers.allow(`${request.ip} ${tenant.id}`))) {
        return tooManyTries(reply, look, "sign in again", {
          href: `${at.base}/sign-in`,
          label: "Back to sign-in",
        });
      }
      try {
        const result = await answer(
          kernel,
          provider,
          isPost
            ? { protocol: "saml", body: await readForm(request.raw, MAX_SAML_BYTES) }
            : { protocol: "oidc", query: at.query },
          actor,
          canonical,
        );
        if (result.purpose === "test") {
          return html(
            reply,
            200,
            messagePage(look, {
              title: result.ok ? "The provider answered" : "The test did not pass",
              text: "Close this tab and look at the result in the console.",
            }),
          );
        }
        return redirect(reply, result.finishUrl, 302);
      } catch (error) {
        if (!(error instanceof SsoRefusal)) throw error;
        return refusedPage(error);
      }
    }

    if (at.step === "finish" && !isPost) {
      const done = await finish(
        db,
        {
          code: at.query.get("code") ?? "",
          base: here,
          audience: "end_users",
          cookie: (name) => readCookie(request, name),
        },
        actor,
      );
      if (!done || done.tenantId !== tenant.id) {
        return html(
          reply,
          410,
          messagePage(look, {
            title: "This sign-in did not finish",
            text: "It took too long, was already used, or was begun in another browser. Start again.",
            link: { href: `${at.base}/sign-in`, label: "Back to sign-in" },
          }),
        );
      }
      await signInEndUser(kernel, request, reply, tenant.id, done.principalId);
      reply.header("set-cookie", cookie(stateCookie(done.stateId), "", 0));
      return redirect(reply, safeReturn(done.returnTo) ?? at.home, 302);
    }

    return missing();
  }

  /** The apps of a tenant's production workspaces that a principal may open, with where each is. */
  async function openableApps(place: Place, tenant: Tenant, principal: Principal) {
    let query = db
      .selectFrom("resource")
      .innerJoin("workspace", "workspace.id", "resource.workspace_id")
      .select([
        "resource.id",
        "resource.path",
        "resource.body",
        "resource.workspace_id",
        "workspace.slug",
      ])
      .where("resource.tenant_id", "=", tenant.id)
      .where("resource.kind", "=", "app")
      .where("workspace.active_bundle_id", "is not", null);
    query =
      place.kind === "domain"
        ? // A hostname for the portal serves the apps of its own workspace.
          query.where("workspace.id", "=", place.domain.workspaceId)
        : // A dev workspace's copy of an app is for the people working on it, who have its address.
          query.where("workspace.type", "=", "production");
    const rows = await query
      .orderBy("workspace.slug")
      .orderBy("resource.path")
      .limit(100)
      .execute();
    const apps: { href: string; title: string; description: string | undefined }[] = [];
    for (const row of rows) {
      const decision = await check(db, principal, "app:read", {
        tenantId: tenant.id,
        workspaceId: row.workspace_id,
        resourceId: row.id,
      });
      if (!decision.allowed) continue;
      const body = row.body as {
        title?: string;
        description?: string;
        published?: boolean;
        interface?: string;
        docs?: string;
      };
      if (body.published === false) continue;
      apps.push({
        href: appBasePath(place, {
          tenantSlug: tenant.slug,
          workspaceSlug: row.slug,
          path: row.path,
        }),
        title: body.title ?? row.path,
        description: body.description,
      });
    }
    return apps;
  }

  // ----- An app -----

  async function serveApp(
    request: FastifyRequest,
    reply: FastifyReply,
    place: Place,
    tenant: Tenant,
    workspace: { id: string; slug: string; active_bundle_id: string | null },
    /** The path under the workspace: the app's path, then the file's. */
    rest: string,
    /** Set at a registered hostname, where the app is known and `rest` is the file's path. */
    fixedApp?: string,
  ) {
    const look = await frame(tenant, workspace.id);
    const home = place.kind === "domain" ? "/" : `${portalPath(place, tenant.slug)}/`;
    const missing = () => html(reply, 404, messagePage(look, NOT_FOUND(home)));
    /** The app is not there. At its own hostname nothing else is either, so there is no way on. */
    const noApp = () =>
      html(reply, 404, messagePage(look, NOT_FOUND(fixedApp === undefined ? home : undefined)));
    // A docs app with the workspace's drafts laid over it, under `_draft`: a preview for its
    // writers. It is looked for first, since an app that is only a draft is in no bundle.
    const preview = draftPreview(rest, fixedApp);
    if (preview) {
      return serveDraftDocs(
        request,
        reply,
        place,
        tenant,
        workspace,
        preview.app,
        preview.file,
        look,
        missing,
      );
    }
    if (!workspace.active_bundle_id) return noApp();
    const stored = await db
      .selectFrom("bundle")
      .select(["id", "storage_key"])
      .where("id", "=", workspace.active_bundle_id)
      .executeTakeFirst();
    if (!stored) return noApp();
    const bundle = await loadBundle(kernel, stored);
    const manifest = bundle.manifests
      .filter((candidate) => candidate.kind === "app")
      .sort((a, b) => b.path.length - a.path.length)
      .find((candidate) =>
        fixedApp !== undefined
          ? candidate.path === fixedApp
          : rest === candidate.path || rest.startsWith(`${candidate.path}/`),
      );
    if (!manifest && fixedApp === undefined) {
      // An app that was renamed: its old address sends the browser to the new one, for good.
      const aliases = await db
        .selectFrom("resource_alias")
        .innerJoin("resource", "resource.id", "resource_alias.resource_id")
        .select(["resource_alias.path", "resource_alias.resource_id", "resource.path as now"])
        .where("resource_alias.workspace_id", "=", workspace.id)
        .where("resource_alias.kind", "=", "app")
        .where("resource_alias.expires_at", ">", new Date())
        .execute();
      const alias = aliases
        .sort((a, b) => b.path.length - a.path.length)
        .find((candidate) => rest === candidate.path || rest.startsWith(`${candidate.path}/`));
      if (alias) {
        const base = appBasePath(place, {
          tenantSlug: tenant.slug,
          workspaceSlug: workspace.slug,
          path: alias.now,
        });
        const inside = rest.slice(alias.path.length + 1);
        const { search } = new URL(request.url, "http://app");
        const to = `${base}${inside.split("/").map(encodeURIComponent).join("/")}${search}`;
        // An app that was renamed and is back at a path it had. Until 0.15.0 a browser was let keep
        // these redirects, so one may hold the first of them, from where the app is now to here,
        // and would go round for ever. With an empty query it is another address to the browser,
        // which then asks for it, and the same one to the app.
        const wasThere = await db
          .selectFrom("resource_version as first")
          .innerJoin("resource_version as later", "later.resource_id", "first.resource_id")
          .select("first.version")
          .where("first.resource_id", "=", alias.resource_id)
          .where("first.path", "=", alias.now)
          .where("later.path", "=", alias.path)
          .whereRef("later.version", ">", "first.version")
          .executeTakeFirst();
        return redirect(reply, wasThere ? `${to}${search === "" ? "?" : "&"}` : to, 308);
      }
    }
    if (!manifest) return noApp();
    const body = manifest.body as {
      title: string;
      entry?: string;
      /** Set on an app that serves an interface: its files are the platform's own. */
      interface?: string;
      /** Set on an app that serves documentation: its pages are drawn here, from the workspace's own. */
      docs?: string;
      /** Set on a docs app that asks its readers whether a page helped: where the answers go. */
      feedback?: { table?: unknown };
      /** False on a docs app that is switched off: its pages and the app are kept, and it is not served. */
      published?: boolean;
      fallback?: boolean;
    };
    const documents = typeof body.docs === "string";
    if (documents && body.published === false) return noApp();
    // The one answer an app takes is a docs app's, from its readers.
    if (!(request.method === "GET" || request.method === "HEAD") && !documents) {
      return plain(reply, 405, "Method not allowed.");
    }
    // Neither runs anything a tenant wrote: an interface is drawn by the platform's own
    // files, and documentation is drawn here.
    const generated = typeof body.interface === "string" || documents;
    // An app with a hostname of its own is served there, and no longer at the shared address
    // (decision 0008): its pages and its sign-in are then that hostname's alone.
    if (place.kind !== "domain") {
      const own = await db
        .selectFrom("app_domain")
        .select(["hostname", "app_path"])
        .where("tenant_id", "=", tenant.id)
        .where("workspace_id", "=", workspace.id)
        .where("enabled", "=", true)
        .where("verified_at", "is not", null)
        .where((where) =>
          where.or([where("app_path", "=", manifest.path), where("app_path", "=", "")]),
        )
        .execute();
      const chosen = own.find((one) => one.app_path === manifest.path) ?? own[0];
      if (chosen) {
        const at = domainUrl(
          kernel,
          chosen.hostname,
          chosen.app_path === "" ? manifest.path : undefined,
        );
        const inside = rest === manifest.path ? "" : rest.slice(manifest.path.length + 1);
        const search = new URL(request.url, "http://app").search;
        return redirect(
          reply,
          `${at}${inside.split("/").map(encodeURIComponent).join("/")}${search}`,
          308,
        );
      }
    }
    const entry = generated ? "index.html" : (body.entry as string);
    const base = appBasePath(place, {
      tenantSlug: tenant.slug,
      workspaceSlug: workspace.slug,
      path: manifest.path,
    });
    const url = new URL(request.url, "http://app");
    if (fixedApp === undefined && rest === manifest.path) {
      // Without the slash, the page's own relative addresses would point beside the app.
      return redirect(reply, `${base}${url.search}`, 308);
    }
    const file = fixedApp !== undefined ? rest : rest.slice(manifest.path.length + 1);

    // The files of an app written as code are fetched by a name made from them, with no sign-in
    // (decision 0008): its pages are sandboxed and send no cookie, and a module script is always
    // fetched as another site's would be. Only its pages need the sign-in.
    if (!generated && file !== "" && file !== entry && !isHtmlFile(file)) {
      const files = appFiles(bundle, manifest.path);
      if (files.has(file)) {
        // The page fetches a module script or a stylesheet as a page with no origin: every step
        // of the way, this one too, must say it may read the answer.
        reply.headers(SANDBOX_CORS_HEADERS);
        return redirect(
          reply,
          `${appFilesBase(tenant.id, workspace.id, appFilesName(files))}${file.split("/").map(encodeURIComponent).join("/")}${url.search}`,
          302,
        );
      }
    }

    const principal = await resolvePrincipal(kernel, request, tenant.id);
    if (
      principal.type === "anonymous" &&
      !(await (isStaticFile(file) ? guestFiles : guestPages).allow(request.ip))
    ) {
      return plain(reply, 429, "Too many requests. Wait a minute and try again.");
    }
    const resource = await db
      .selectFrom("resource")
      .select("id")
      .where("workspace_id", "=", workspace.id)
      .where("kind", "=", "app")
      .where("path", "=", manifest.path)
      .executeTakeFirst();
    if (!resource) return noApp();
    const decision = await check(db, principal, "app:read", {
      tenantId: tenant.id,
      workspaceId: workspace.id,
      resourceId: resource.id,
    });
    const portal = portalPath(place, tenant.slug);
    if (!decision.allowed) {
      if (principal.type === "anonymous") {
        return redirect(
          reply,
          `${portal}/sign-in?return=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
        );
      }
      return html(reply, 403, messagePage(look, NOT_ALLOWED, { portal, who: who(principal) }));
    }

    if (documents) {
      // A picture kept beside the pages is one of the app's files.
      const pictures = appFiles(bundle, manifest.path);
      const picture = pictures.get(file);
      if (picture) return serveDocsFile(request, reply, tenant.id, picture);
      return serveDocs(request, reply, {
        look,
        tenantId: tenant.id,
        workspaceId: workspace.id,
        principal,
        bundleId: stored.id,
        resources: bundle.manifests,
        app: {
          path: manifest.path,
          key: keyOf(manifest),
          title: body.title,
          docs: body.docs as string,
          ...(typeof body.feedback?.table === "string" ? { feedback: body.feedback.table } : {}),
        },
        base,
        file,
        pictures,
      });
    }

    // The files that draw an interface. A docs app is served above, its pages and its files.
    const runtime = generated ? await kernel.screens.files() : undefined;
    if (runtime && runtime.size === 0) {
      return html(
        reply,
        503,
        messagePage(look, {
          title: "This app cannot be shown here",
          text: "This instance was started without the files that draw apps made in the console. Whoever runs it needs to set SCREENS_DIR.",
        }),
      );
    }
    const files: Map<string, { path: string; sha256: string; contentType: string }> =
      runtime ?? appFiles(bundle, manifest.path);
    let asset = file === "" ? undefined : files.get(file);
    // An address that names no file is a screen of the app, which the page itself draws.
    // A last part with a dot, such as `users/j.smith`, is a screen too when the browser asks
    // for a page and no file has that name.
    const wantsPage = String(request.headers.accept ?? "").includes("text/html");
    const isPage =
      !asset &&
      (file === "" || (body.fallback !== false && (wantsPage || !/\.[A-Za-z0-9]+$/.test(file))));
    if (isPage) asset = files.get(entry);
    if (!asset) return missing();

    reply
      .header(
        "content-security-policy",
        // An app written as code is sandboxed wherever it is served (decision 0008). An interface
        // is drawn by the platform's own files.
        generated ? APP_POLICY : CODE_APP_POLICY,
      )
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "same-origin");
    const content =
      runtime?.get(asset.path)?.content ?? (await readAsset(kernel, tenant.id, asset.sha256));
    if (isPage || asset.path === entry) {
      // The names of the app's pages: the page that draws before the app is read says them,
      // so a slow first load shows where the person is going, not gray shapes.
      const interfaceBody =
        generated && typeof body.interface === "string"
          ? (bundle.manifests.find(
              (candidate) => candidate.kind === "interface" && candidate.path === body.interface,
            )?.body as { pages?: { id: string; title: string; kind?: string }[] } | undefined)
          : undefined;
      const pageNames = (interfaceBody?.pages ?? [])
        .filter((one) => one.kind === undefined || one.kind === "page")
        .map((one) => ({ id: one.id, title: one.title }));
      const page = injectContext(content.toString("utf8"), {
        base,
        // What gives a client built before 0.7 the page's token (decision 0008).
        ...(generated ? {} : { script: APP_SHIM_PATH }),
        themeHref: look.themeHref,
        iconsHref: look.iconsHref,
        data: {
          api: "/api/v1",
          tenant: {
            id: tenant.id,
            slug: tenant.slug,
            name: tenant.name,
            logo: look.logoHref !== undefined,
            ...(look.logoVersion ? { logoVersion: look.logoVersion } : {}),
          },
          workspace: { id: workspace.id, slug: workspace.slug },
          app: {
            path: manifest.path,
            title: body.title,
            ...(generated ? { interface: body.interface } : {}),
            ...(pageNames.length > 0 ? { pages: pageNames } : {}),
          },
          base,
          portal,
          principal: {
            type: principal.type,
            id: principal.id,
            name: principal.name ?? null,
            email: principal.email ?? null,
            ...(await endUserIdentity(db, tenant.id, principal)),
            // A member's groups come too, named and keyed as an end user's are, to an app
            // made in the console and to one written as code alike.
            ...(principal.type === "member" && principal.id
              ? await memberGroups(db, tenant.id, principal.id)
              : {}),
          },
          // What the sandboxed page calls the API with: it has no cookie (decision 0008).
          ...(generated ? {} : { token: tokenFor(kernel, request, tenant.id, principal) }),
        },
      });
      return reply
        .code(200)
        .header("content-type", "text/html; charset=utf-8")
        .header("cache-control", "no-store")
        .send(page);
    }
    const etag = `"${asset.sha256}"`;
    reply.header("etag", etag).header(
      "cache-control",
      // Private: the file was served to someone who may open the app, and to no cache for others.
      isHashedName(asset.path, asset.sha256)
        ? "private, max-age=31536000, immutable"
        : "private, no-cache",
    );
    if (request.headers["if-none-match"] === etag) return reply.code(304).send();
    // The platform's own files are kept compressed too: the best one the browser takes is sent.
    const packed = runtime?.get(asset.path);
    const accepts = String(request.headers["accept-encoding"] ?? "");
    if (packed?.br && /\bbr\b/.test(accepts)) {
      reply.header("content-encoding", "br").header("vary", "accept-encoding");
      return reply.code(200).header("content-type", asset.contentType).send(packed.br);
    }
    if (packed?.gzip && /\bgzip\b/.test(accepts)) {
      reply.header("content-encoding", "gzip").header("vary", "accept-encoding");
      return reply.code(200).header("content-type", asset.contentType).send(packed.gzip);
    }
    return reply.code(200).header("content-type", asset.contentType).send(content);
  }

  /**
   * A file of a docs app: one of the pictures its pages show. It is the tenant's own, served at
   * an address other tenants' apps share, so it is served sandboxed wherever it is (decision
   * 0008), with no origin, no script and no network. Its type is the one its name says, from a
   * fixed list: what the bundle says it is is not used.
   */
  async function serveDocsFile(
    request: FastifyRequest,
    reply: FastifyReply,
    tenantId: string,
    asset: { path: string; sha256: string },
  ) {
    const etag = `"${asset.sha256}"`;
    reply
      .header("content-security-policy", CODE_APP_FILE_POLICY)
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "same-origin")
      .header("etag", etag)
      // Private: the file was served to someone who may open the app, and to no cache for others.
      .header(
        "cache-control",
        isHashedName(asset.path, asset.sha256)
          ? "private, max-age=31536000, immutable"
          : "private, no-cache",
      );
    if (request.headers["if-none-match"] === etag) return reply.code(304).send();
    return reply
      .code(200)
      .header("content-type", docsPictureType(asset.path) ?? "application/octet-stream")
      .send(await readAsset(kernel, tenantId, asset.sha256));
  }

  /** A page's source among resources, by its path in the workspace. */
  function sourceIn(resources: readonly ResourceLike[], path: string): string | undefined {
    const found = resources.find((one) => one.kind === "doc" && one.path === path);
    const source = (found?.body as { source?: unknown } | undefined)?.source;
    return typeof source === "string" ? source : undefined;
  }

  /** What a docs app answers its own script with. Private, as the page it was asked from. */
  function sendJson(reply: FastifyReply, body: unknown, preview = false) {
    return reply
      .code(200)
      .header("content-type", "application/json; charset=utf-8")
      .header("x-content-type-options", "nosniff")
      .header("cache-control", preview ? "no-store" : "private, no-cache")
      .send(JSON.stringify(body));
  }

  /** A docs app's changelog as RSS, with whole addresses, or nothing where it has no entries. */
  function sendFeed(
    request: FastifyRequest,
    reply: FastifyReply,
    drawn: SiteView,
    preview = false,
  ) {
    const feed = changelogFeed(drawn.set, {
      title: drawn.title,
      base: drawn.base,
      origin: kernel.hosts.originOf(request),
    });
    if (feed === undefined) return undefined;
    return (
      reply
        .code(200)
        .header("content-type", "application/rss+xml; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        // Opened in a browser, the feed has no origin and runs nothing.
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("cache-control", preview ? "no-store" : "private, no-cache")
        .send(feed)
    );
  }

  /** A page's Markdown, for whoever may read the page. */
  function sendMarkdown(reply: FastifyReply, body: string, preview = false) {
    return reply
      .code(200)
      .header("content-type", "text/markdown; charset=utf-8")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .header("cache-control", preview ? "no-store" : "private, no-cache")
      .send(body);
  }

  /**
   * Answers an address under a docs app, for someone who may open the app:
   * a page, a search, or the page a renamed one moved to.
   */
  async function serveDocs(
    request: FastifyRequest,
    reply: FastifyReply,
    at: {
      look: PageFrame;
      tenantId: string;
      workspaceId: string;
      /** Who reads: what a resource's words say is told only to one who may use the resource. */
      principal: Principal;
      bundleId: string;
      resources: readonly ResourceLike[];
      app: DocsApp;
      base: string;
      /** What follows the app's own address. */
      file: string;
      /** The app's own files: the pictures its pages show. */
      pictures: ReadonlyMap<string, unknown>;
    },
  ) {
    // When each page last changed: read once for each deployed bundle, with its pages.
    const updated = docsKept(at.bundleId, at.app)
      ? undefined
      : new Map(
          (
            await db
              .selectFrom("resource")
              .select(["path", "updated_at"])
              .where("workspace_id", "=", at.workspaceId)
              .where("kind", "=", "doc")
              .where("path", "like", `${at.app.docs}/%`)
              .execute()
          ).map((row) => [row.path, row.updated_at] as const),
        );
    const docs = docsOf(at.bundleId, at.app, at.resources, productNames(kernel.config), updated);
    warnOfClashes(kernel, at.bundleId, at.app.path, docs.built.issues);
    // The pages this reader said whether they helped, kept in their browser and nowhere else.
    const voted = new Set((readCookie(request, VOTE_COOKIE) ?? "").split(".").filter(Boolean));
    const voteOf = (page: string) =>
      createHash("sha256").update(`${at.app.path}:${page}`).digest("hex").slice(0, 10);
    const drawn: SiteView = {
      title: at.app.title,
      look: at.look,
      base: at.base,
      set: docs.built.set,
      resolve: {
        asset: (file: string) => (at.pictures.has(file) ? `${at.base}${file}` : undefined),
      },
      ...(at.app.feedback
        ? { feedback: { said: (page: string) => voted.has(voteOf(page)), recording: true } }
        : {}),
    };
    const send = (status: number, body: string) =>
      reply
        .code(status)
        .header("content-type", "text/html; charset=utf-8")
        .header("content-security-policy", DOCS_POLICY)
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "same-origin")
        // Private: it was drawn for someone who may open the app. Checked again each time.
        .header("cache-control", "private, no-cache")
        .send(body);

    if (at.file === "_feedback") {
      if (request.method !== "POST" || !at.app.feedback) return send(404, notFoundPage(drawn));
      if (!ownForm(request)) return plain(reply, 403, "This form was sent from another site.");
      if (!(await votes.allow(`${request.ip} ${at.workspaceId}`))) {
        return plain(reply, 429, "Too many answers. Wait a minute and try again.");
      }
      const form = await readForm(request.raw, 2048);
      const page = pageAt(docs.built.set, String(form.page ?? ""));
      if (page === undefined || (form.helpful !== "yes" && form.helpful !== "no")) {
        return plain(reply, 400, "Say which page, and whether it helped.");
      }
      const id = voteOf(page);
      // A field no person sees, filled in, is a robot's: it is thanked, and nothing is kept.
      if (!form.website && !voted.has(id)) {
        try {
          const table = await pathNow(db, at.workspaceId, at.app.feedback, "table");
          const target = await describeTable(
            (await kernel.data.forTenant(at.tenantId)).owner,
            at.workspaceId,
            table,
          );
          // Kept as the workspace keeps a row its own code writes: nothing says who the reader is.
          const scope = { principalId: null, all: true };
          await withData(kernel, at, scope, (data) =>
            insertRows(
              data,
              target,
              [
                {
                  // The app's key, which a rename keeps; and its name, for people to read.
                  site_key: at.app.key ?? at.app.path,
                  site: at.app.title,
                  page,
                  helpful: form.helpful === "yes",
                  version: at.bundleId,
                  at: new Date().toISOString(),
                },
              ],
              scope,
            ),
          );
        } catch (error) {
          request.log.warn({ err: error }, "A reader's answer could not be kept.");
          return plain(reply, 503, "Your answer could not be kept. Try again later.");
        }
      }
      const kept = [...voted, id].filter((one, at, all) => all.indexOf(one) === at).slice(-200);
      reply.header(
        "set-cookie",
        [
          `${VOTE_COOKIE}=${kept.join(".")}`,
          `Path=${at.base}`,
          "HttpOnly",
          "SameSite=Lax",
          `Max-Age=${60 * 60 * 24 * 365}`,
          ...(request.protocol === "https" ? ["Secure"] : []),
        ].join("; "),
      );
      if ((request.headers.accept ?? "").includes("application/json")) {
        return sendJson(reply, { kept: true });
      }
      return redirect(reply, `${at.base}${urlOf(page)}#feedback`);
    }
    const asked = request.query as { q?: unknown; in?: unknown; type?: unknown } | undefined;
    const query = String(asked?.q ?? "").slice(0, 200);
    if (at.file === "_search") {
      const type = typeof asked?.type === "string" ? asked.type.slice(0, 40) : undefined;
      return send(
        200,
        searchPage(drawn, query, docs.search.search(query, 30, type ? { type } : {})),
      );
    }
    if (at.file === "_search.json") {
      const collection = typeof asked?.in === "string" ? asked.in.slice(0, 255) : undefined;
      return sendJson(
        reply,
        searchAnswer(
          drawn,
          docs.search.grouped(query, {
            ...(collection ? { collection } : {}),
            ...(typeof asked?.type === "string" ? { type: asked.type.slice(0, 40) } : {}),
          }),
        ),
      );
    }
    if (at.file === "changelog.xml") {
      const sent = sendFeed(request, reply, drawn);
      if (sent) return sent;
    }
    const markdown = pageMarkdown(docs.built.set, at.file, (page) =>
      sourceIn(at.resources, `${at.app.docs}/${page}`),
    );
    if (markdown !== undefined) return sendMarkdown(reply, markdown);
    const path = pageAt(docs.built.set, at.file);
    if (path !== undefined) {
      const words = await wordsFor({
        config: kernel.config,
        db,
        workspaceId: at.workspaceId,
        set: docs.built.set,
        pages: [path],
        mayKnow: describer(
          async (permission, resourceId) =>
            (
              await check(db, at.principal, permission, {
                tenantId: at.tenantId,
                workspaceId: at.workspaceId,
                ...(resourceId ? { resourceId } : {}),
              })
            ).allowed,
        ),
      });
      return send(200, docPage(withWords(drawn, words), path));
    }

    // A page that was renamed: its old address sends the browser to the new one, for good.
    const wanted = `${at.app.docs}/${trimTrailingSlashes(at.file)}`;
    const moved = await db
      .selectFrom("resource_alias")
      .innerJoin("resource", "resource.id", "resource_alias.resource_id")
      .select("resource.path as now")
      .where("resource_alias.workspace_id", "=", at.workspaceId)
      .where("resource_alias.kind", "=", "doc")
      .where("resource_alias.path", "in", [wanted, `${wanted}/index`])
      .where("resource_alias.expires_at", ">", new Date())
      .executeTakeFirst();
    if (moved?.now.startsWith(`${at.app.docs}/`)) {
      const now = moved.now.slice(at.app.docs.length + 1);
      if (docs.built.set.pages.has(now)) return redirect(reply, `${at.base}${urlOf(now)}`, 308);
    }
    return send(404, notFoundPage(drawn));
  }

  /**
   * A docs app as it would be if every draft of the workspace's documentation
   * were deployed now. Only a member who may read the workspace's
   * documentation in the console sees it, whoever the app itself is bound to:
   * a draft is not for the app's readers yet. To anyone else it is not there.
   */
  async function serveDraftDocs(
    request: FastifyRequest,
    reply: FastifyReply,
    place: Place,
    tenant: Tenant,
    workspace: { id: string; slug: string; active_bundle_id: string | null },
    appPath: string,
    file: string,
    look: PageFrame,
    missing: () => unknown,
  ) {
    const principal = await resolvePrincipal(kernel, request, tenant.id);
    if (principal.type !== "member") return missing();
    const at = { tenantId: tenant.id, workspaceId: workspace.id };
    const reads =
      (await check(db, principal, "doc:read", at)).allowed ||
      (await check(db, principal, "resource:read", at)).allowed;
    if (!reads) return missing();
    const { resources, apps } = await workingDocs(db, workspace.id);
    const app = apps.find((one) => one.path === appPath);
    if (!app) return missing();
    const { set } = buildDocs(
      kernel.config,
      app,
      resources.filter((one) => one.state !== "removed"),
    );
    // Pictures are the deployed app's: a picture is not drafted in the console.
    const stored = workspace.active_bundle_id
      ? await db
          .selectFrom("bundle")
          .select(["id", "storage_key"])
          .where("id", "=", workspace.active_bundle_id)
          .executeTakeFirst()
      : undefined;
    const pictures = stored
      ? appFiles(await loadBundle(kernel, stored), app.path)
      : new Map<string, unknown>();
    const served = appBasePath(place, {
      tenantSlug: tenant.slug,
      workspaceSlug: workspace.slug,
      path: app.path,
    });
    const drawn: SiteView = {
      title: app.title,
      look,
      base: `${served}_draft/`,
      set,
      resolve: {
        asset: (picture: string) => (pictures.has(picture) ? `${served}${picture}` : undefined),
      },
      notice:
        "A preview, with the workspace's drafts. Only members who may read its documentation see this. Its readers see what is deployed.",
      // Readers are asked whether a page helped. Nothing said in a preview is kept.
      ...(app.feedback ? { feedback: { said: () => false, recording: false } } : {}),
    };
    const send = (status: number, body: string) =>
      reply
        .code(status)
        .header("content-type", "text/html; charset=utf-8")
        .header("content-security-policy", DOCS_POLICY)
        .header("x-content-type-options", "nosniff")
        .header("x-robots-tag", "noindex")
        .header("referrer-policy", "same-origin")
        .header("cache-control", "no-store")
        .send(body);
    const asked = request.query as { q?: unknown; in?: unknown; type?: unknown } | undefined;
    const query = String(asked?.q ?? "").slice(0, 200);
    if (file === "_search" || file === "_search.json") {
      const index = loadSearchIndex(buildSearchIndex(set));
      const type = typeof asked?.type === "string" ? asked.type.slice(0, 40) : undefined;
      if (file === "_search") {
        return send(200, searchPage(drawn, query, index.search(query, 30, type ? { type } : {})));
      }
      const collection = typeof asked?.in === "string" ? asked.in.slice(0, 255) : undefined;
      return sendJson(
        reply,
        searchAnswer(
          drawn,
          index.grouped(query, {
            ...(collection ? { collection } : {}),
            ...(type ? { type } : {}),
          }),
        ),
        true,
      );
    }
    if (file === "changelog.xml") {
      const sent = sendFeed(request, reply, drawn, true);
      if (sent) return sent;
    }
    const markdown = pageMarkdown(set, file, (page) => sourceIn(resources, `${app.docs}/${page}`));
    if (markdown !== undefined) return sendMarkdown(reply, markdown, true);
    const path = pageAt(set, file);
    if (path === undefined) return send(404, notFoundPage(drawn));
    const words = await wordsFor({
      config: kernel.config,
      db,
      workspaceId: workspace.id,
      set,
      pages: [path],
      mayKnow: describer(
        async (permission, resourceId) =>
          (
            await check(db, principal, permission, {
              ...at,
              ...(resourceId ? { resourceId } : {}),
            })
          ).allowed,
      ),
    });
    return send(200, docPage(withWords(drawn, words), path));
  }

  /** Which app of a bundle has its files under a name: `<bundle id>` to name to app path. */
  const filesNames = new Map<string, Map<string, string>>();

  /**
   * `/_apps/<tenant>/<workspace>/<name>/<file>`: a file of an app written as code, by the name
   * made from the app's files. No cookie is read and none is set; the answer is the same for
   * everyone and never changes. A page opened before a deploy finds its files for a while after,
   * in the workspace's latest bundles.
   */
  async function serveAppFile(
    request: FastifyRequest,
    reply: FastifyReply,
    place: Place,
    path: string,
  ) {
    reply
      .header("content-security-policy", CODE_APP_FILE_POLICY)
      .header("x-content-type-options", "nosniff")
      .header("referrer-policy", "no-referrer")
      .headers(SANDBOX_CORS_HEADERS)
      .header("cross-origin-resource-policy", "cross-origin");
    const gone = () => plain(reply, 404, "There is no such file.");
    const segments = decodeSegments(path.slice(1));
    if (!segments || segments.length < 5) return gone();
    const [, tenantId, workspaceId, name] = segments as [string, string, string, string];
    const file = segments.slice(4).join("/");
    if (!isId(tenantId) || !isId(workspaceId) || !/^[0-9a-f]{32}$/.test(name)) return gone();
    // A hostname a tenant registered serves that tenant's files only.
    if (place.kind === "domain" && place.domain.tenantId !== tenantId) return gone();
    if (!(await guestFiles.allow(request.ip))) {
      return plain(reply, 429, "Too many requests. Wait a minute and try again.");
    }
    const workspace = await db
      .selectFrom("workspace")
      .select(["id", "active_bundle_id"])
      .where("id", "=", workspaceId)
      .where("tenant_id", "=", tenantId)
      .executeTakeFirst();
    if (!workspace) return gone();
    const latest = await db
      .selectFrom("bundle")
      .select(["id", "storage_key"])
      .where("workspace_id", "=", workspace.id)
      .orderBy("created_at", "desc")
      .limit(FILES_KEPT_BUNDLES)
      .execute();
    const active = latest.find((one) => one.id === workspace.active_bundle_id);
    const looked = active ? [active, ...latest.filter((one) => one !== active)] : latest;
    if (!active && workspace.active_bundle_id) {
      const stored = await db
        .selectFrom("bundle")
        .select(["id", "storage_key"])
        .where("id", "=", workspace.active_bundle_id)
        .executeTakeFirst();
      if (stored) looked.unshift(stored);
    }
    for (const stored of looked) {
      let names = filesNames.get(stored.id);
      const bundle = await loadBundle(kernel, stored);
      if (!names) {
        names = new Map();
        for (const manifest of bundle.manifests) {
          if (manifest.kind !== "app") continue;
          const body = manifest.body as { interface?: unknown; docs?: unknown };
          if (typeof body.interface === "string" || typeof body.docs === "string") continue;
          names.set(appFilesName(appFiles(bundle, manifest.path)), manifest.path);
        }
        filesNames.set(stored.id, names);
        if (filesNames.size > 500) filesNames.delete(filesNames.keys().next().value as string);
      }
      const appPath = names.get(name);
      if (appPath === undefined) continue;
      const asset = appFiles(bundle, appPath).get(file);
      if (!asset) return gone();
      const etag = `"${asset.sha256}"`;
      reply
        .header("etag", etag)
        .header("cache-control", "public, max-age=31536000, immutable")
        .header("content-type", asset.contentType);
      if (request.headers["if-none-match"] === etag) return reply.code(304).send();
      const content = await readAsset(kernel, tenantId, asset.sha256);
      return reply.code(200).send(request.method === "HEAD" ? undefined : content);
    }
    return gone();
  }

  /** `/_widgets/<tenant>/x/<name>@<version>/<file>`. */
  async function serveWidgetFile(
    request: FastifyRequest,
    reply: FastifyReply,
    place: Place,
    path: string,
  ) {
    const segments = decodeSegments(path.slice(1));
    const gone = () => plain(reply, 404, "There is no such file.");
    if (segments?.length !== 5) return gone();
    const [, slug, pack, named, file] = segments as [string, string, string, string, string];
    const at = named.lastIndexOf("@");
    if (pack !== "x" || at < 1) return gone();
    if (!(await guestFiles.allow(request.ip))) {
      return plain(reply, 429, "Too many requests. Wait a minute and try again.");
    }
    const row = await db
      .selectFrom("widget_version")
      .innerJoin("tenant", "tenant.id", "widget_version.tenant_id")
      .select(["widget_version.files", "tenant.id as tenantId"])
      .where("tenant.slug", "=", slug)
      .where("widget_version.type", "=", `x/${named.slice(0, at)}`)
      .where("widget_version.version", "=", named.slice(at + 1))
      .executeTakeFirst();
    // A hostname a tenant registered serves that tenant's widgets only.
    if (!row || (place.kind === "domain" && place.domain.tenantId !== row.tenantId)) return gone();
    const asset = row.files.find((one) => one.path === file);
    if (!asset) return gone();
    const content = await readAsset(kernel, row.tenantId, asset.sha256);
    // A version's files never change, so a browser keeps them for good. No cookie is read, and
    // none is set: the answer is the same for everyone.
    return (
      reply
        .code(200)
        // What the file is is said by its name, not by what the bundle that listed it claims: a
        // widget is one page and one script, and nothing else is served as anything else.
        .header("content-type", widgetFileType(file))
        .header("content-security-policy", WIDGET_POLICY)
        .header("x-content-type-options", "nosniff")
        .header("referrer-policy", "no-referrer")
        .header("cache-control", "public, max-age=31536000, immutable")
        .send(request.method === "HEAD" ? undefined : content)
    );
  }

  // ----- Which is which -----

  app.addHook("onRequest", async (request, reply) => {
    const url = new URL(request.url, "http://app");
    const path = url.pathname;
    if (path === "/api" || path.startsWith("/api/")) return;
    const place = await kernel.hosts.place(request);
    // A name a tenant holds and has turned off serves nothing, not the console either. Its check
    // address, under /api, still answers.
    if (place.kind === "main" && !kernel.hosts.isOwn(hostnameOf(request.host))) {
      if (await kernel.hosts.turnedOff(hostnameOf(request.host))) {
        return plain(
          reply,
          404,
          "This hostname is not served here. Its registration is turned off.",
        );
      }
    }
    const isPage = request.method === "GET" || request.method === "HEAD";
    if (!isPage && request.method !== "POST") {
      if (place.kind === "main" && !path.startsWith("/apps/") && !path.startsWith("/portal/"))
        return;
      return plain(reply, 405, "Method not allowed.");
    }

    // The stylesheet and the script of a docs site. A name with a hash in it is the file of one
    // release for ever; the names without are for a page an older release drew.
    const platformFile = DOCS_ASSET_PATH.exec(path);
    if (platformFile) {
      const file = docsAsset(platformFile[1] as string);
      if (!file) return plain(reply, 404, "There is no such file.");
      return reply
        .code(200)
        .header("content-type", `${file.type}; charset=utf-8`)
        .header("x-content-type-options", "nosniff")
        .header(
          "cache-control",
          file.immutable ? "public, max-age=31536000, immutable" : "public, max-age=3600",
        )
        .send(file.body);
    }

    // What draws a diagram on a page of documentation: Mermaid, and the instance's own pan and
    // zoom. It is built with the console and fetched only by a page that has a diagram.
    if (path === "/_platform/diagrams.js") {
      // The console's build writes compressed copies beside it: the best the browser takes is sent.
      const accepts = String(request.headers["accept-encoding"] ?? "");
      const encoding = /\bbr\b/.test(accepts)
        ? "br"
        : /\bgzip\b/.test(accepts)
          ? "gzip"
          : undefined;
      const drawing = diagramsScript(encoding);
      if (drawing === undefined) return plain(reply, 404, "Not found.");
      if (drawing.encoding) reply.header("content-encoding", drawing.encoding);
      return reply
        .code(200)
        .header("content-type", "text/javascript; charset=utf-8")
        .header("vary", "accept-encoding")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "public, max-age=3600")
        .send(drawing.body);
    }

    if (path === APP_SHIM_PATH) {
      return reply
        .code(200)
        .header("content-type", "text/javascript; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "public, max-age=3600")
        .headers(SANDBOX_CORS_HEADERS)
        .send(APP_SHIM_JS);
    }

    if (path === "/_platform/portal.css") {
      return reply
        .code(200)
        .header("content-type", "text/css; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "public, max-age=3600")
        .send(PORTAL_CSS);
    }
    // The theme of a page that is no tenant's.
    if (path === PLAIN_THEME_PATH) {
      return reply
        .code(200)
        .header("content-type", "text/css; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "public, max-age=3600")
        .send(themeCss(DEFAULT_THEME));
    }

    // The files of a developer's widget: the frame page and its one script, which a sandboxed
    // frame loads. Nothing here reads or sets a cookie, and nothing depends on who asks.
    if (path.startsWith("/_widgets/")) {
      // On every answer, a refusal and a redirect too: whatever is opened at this address is
      // opened with no origin.
      reply.header("content-security-policy", WIDGET_POLICY);
      if (!isPage) return plain(reply, 405, "Method not allowed.");
      // With a second address the frames come from it, as apps do. Without one they come from the
      // console's: the policy sandboxes the page, so it holds no cookie wherever it is opened.
      if (place.kind === "main" && kernel.hosts.hasAppsAddress) {
        return redirect(reply, `${kernel.hosts.appsOrigin}${path}${url.search}`, 307);
      }
      return serveWidgetFile(request, reply, place, path);
    }

    // The files of apps written as code, by a name made from them, for their sandboxed pages.
    if (path.startsWith("/_apps/")) {
      if (!isPage) return plain(reply, 405, "Method not allowed.");
      if (place.kind === "main" && kernel.hosts.hasAppsAddress) {
        return redirect(reply, `${kernel.hosts.appsOrigin}${path}${url.search}`, 307);
      }
      return serveAppFile(request, reply, place, path);
    }

    if (place.kind === "domain") {
      const tenant = await tenantBy("id", place.domain.tenantId);
      const workspace = await db
        .selectFrom("workspace")
        .select(["id", "slug", "active_bundle_id"])
        .where("id", "=", place.domain.workspaceId)
        .executeTakeFirst();
      if (!tenant || !workspace) return plain(reply, 404, "Not found.");
      if (path === "/_" || path.startsWith("/_/")) {
        return portal(request, reply, place, tenant, path.slice(2), url.searchParams);
      }
      const everything = place.domain.appPath === "";
      // A hostname for the portal has the portal's home at its root.
      if (everything && path === "/") {
        return portal(request, reply, place, tenant, "", url.searchParams);
      }
      // A docs app takes one answer of its readers: whether a page helped.
      if (!isPage && !path.endsWith("/_feedback")) return plain(reply, 405, "Method not allowed.");
      const segments = decodeSegments(path.slice(1));
      if (!segments) return plain(reply, 400, "That address is not valid.");
      return serveApp(
        request,
        reply,
        place,
        tenant,
        workspace,
        segments.join("/"),
        everything ? undefined : place.domain.appPath,
      );
    }

    const isApps = path.startsWith("/apps/");
    const isPortal = path.startsWith("/portal/");
    if (!isApps && !isPortal) {
      // The second address has apps and the API. The console is not there.
      if (place.kind === "apps") return plain(reply, 404, "Not found.");
      return;
    }
    // With a second address configured, apps are served there and nowhere else.
    if (place.kind === "main" && kernel.hosts.hasAppsAddress) {
      return redirect(reply, `${kernel.hosts.appsOrigin}${path}${url.search}`, isPage ? 307 : 308);
    }
    const segments = decodeSegments(path.slice(1));
    if (!segments) return plain(reply, 400, "That address is not valid.");
    const tenant = segments[1] ? await tenantBy("slug", segments[1]) : undefined;
    if (!tenant) return plain(reply, 404, "Not found.");

    if (isPortal) {
      const sub = segments.slice(2).join("/");
      return portal(request, reply, place, tenant, sub === "" ? "" : `/${sub}`, url.searchParams);
    }
    if (!isPage && !path.endsWith("/_feedback")) return plain(reply, 405, "Method not allowed.");
    const workspace = segments[2]
      ? await db
          .selectFrom("workspace")
          .select(["id", "slug", "active_bundle_id"])
          .where("tenant_id", "=", tenant.id)
          .where("slug", "=", segments[2])
          .executeTakeFirst()
      : undefined;
    if (!workspace) {
      return html(
        reply,
        404,
        messagePage(await frame(tenant), NOT_FOUND(`${portalPath(place, tenant.slug)}/`)),
      );
    }
    return serveApp(request, reply, place, tenant, workspace, segments.slice(3).join("/"));
  });
}

const NOT_FOUND = (home: string | undefined) => ({
  title: "Nothing here",
  text: "There is no page at this address.",
  ...(home === undefined ? {} : { link: { href: home, label: "Go to the start" } }),
});
const NOT_ALLOWED = {
  title: "Not for this account",
  text: "This account may not open this app. If you think it should, ask the person who gave you the account.",
};
const LINK_EXPIRED = (portal: string) => ({
  title: "This link no longer works",
  text: "It was used, it expired or it was canceled. Ask for a new one.",
  link: { href: `${portal}/sign-in`, label: "Sign in" },
});
const PROOF_EXPIRED = (portal: string) => ({
  title: "This link no longer works",
  text: "It has been used already, or it has run out. Sign in, and a new one will be sent.",
  link: { href: `${portal}/sign-in`, label: "Sign in" },
});
const NO_SIGN_UP = (portal: string) => ({
  title: "Accounts are by invitation",
  text: "You cannot create an account here yourself. Ask for an invitation.",
  link: { href: `${portal}/sign-in`, label: "Sign in" },
});

export type { Notice };

/** A member's groups in a tenant, by name and by key, as an end user's are given to an app. */
async function memberGroups(
  db: Db,
  tenantId: string,
  memberId: string,
): Promise<{ groups: string[]; groupKeys: string[] }> {
  const rows = await db
    .selectFrom("group_member")
    .innerJoin("principal_group", "principal_group.id", "group_member.group_id")
    .select(["principal_group.name", "principal_group.key"])
    .where("group_member.member_id", "=", memberId)
    .where("principal_group.tenant_id", "=", tenantId)
    .orderBy("principal_group.name")
    .execute();
  return { groups: rows.map((row) => row.name), groupKeys: rows.map((row) => row.key) };
}
