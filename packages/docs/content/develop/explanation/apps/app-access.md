---
title: How access to an app works
description: "What decides who may open an app and what it may do for them: sessions, roles and bindings, the app-only ceiling, row rules, scripts, guests and limits."
subjects: [apps, access]
---

An app is code that runs in someone's browser and calls the instance as that person. An app written as code runs in a sandbox: its page has no origin of its own, and it calls with a short-lived token. Nothing in the app decides what the person may do: the instance does, on every call, from who they are and the bindings they hold. This page says how.

## The idea

Three questions are asked, and each has its own answer.

- **May this person open the app?** They need `app:read` at the app. If they are not signed in, they are sent to the tenant's sign-in page and brought back. If they are signed in and lack it, they see a page, "Not for this account", with "This account may not open this app. If you think it should, ask the person who gave you the account."
- **What may the page read and do?** Each call it makes is checked as a call from that person: reading rows needs `data:read` at the table, starting a script needs `run:write` at the script, and so on.
- **Which rows?** Reading is held to the table's row rules.

An app that is open to someone and reads a table they have no binding at opens, and shows nothing.

## Who the person is

| Who | How they are known |
| --- | --- |
| A member of the tenant | At the instance's own address, by their console session, which gives the page a token for apps. At an address of the app's own, they are carried over with a hand-off: a code, good for one use and 60 seconds, bound to the address, and made only from a member's own sign-in (an API key is refused). The session it starts lasts 12 hours. |
| An end user | By signing in at the tenant's sign-in page. Their session lasts 30 days. |
| Anyone | Not signed in: `anonymous`. They are known only by the bindings made to `anonymous`. |

The session is a cookie named for the tenant, `vx_app_` and the tenant's ID, set for the address the app is served at, `HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS. A console session is 7 days; that is a different cookie. A request that changes something with a cookie and comes from another origin is refused with 403 `cross_site`.

### What a code app's page holds

The browser opens a page of an app written as code in a sandbox, so the page never holds a cookie. The instance reads the cookie when it serves the page, and puts an **app token** (`vxa_…`) in the page. The token names the tenant, the address, the sign-in it stands on and the person. It lasts 10 minutes, and `@volvel/app` renews it before it ends. Every call the client makes carries it as `Authorization: Bearer`. It is worth nothing once the sign-in it stands on ends or the person is disabled. A member's token is always limited to what apps use, also at the console's address (see below). A page that is not signed in has no token, and is known as `anonymous`.

### What proves an end user's email address

An address a person types is not an address they own. Anyone can type anyone's. So the instance keeps two things apart: the address the account was made with, and whether that address is **proved**. An end user's address is proved when:

- they open the link sign-up mailed to it, and press **Finish and sign in**;
- they use an invitation link or a password reset link that the instance mailed to the address. A link a member of staff copied from the console and passed on does not prove it: whoever holds it need not read that mailbox;
- they sign in through an identity provider that vouches for the address. Either the address's domain is proved for the provider, or the provider says the address is verified (`email_verified: true` from an OIDC provider), or, for a SAML provider, the tenant chose **Take the provider's word on emails**;
- a directory pushes them with SCIM on the same terms: a proved domain, or **Take the provider's word on emails**.

Once an address is proved it stays proved. An account made before this was built is unproved until one of these happens: a person who resets their password by a mailed link becomes proved.

Where the instance sends mail, sign-up does not sign anyone in. It makes the account, mails a link and waits. Until the link is used, a sign-in with the right password is refused with `email_unproved` (403), and sends a new link. A wrong password only says the email or the password is wrong, so the answer tells a stranger nothing about the account. Where the instance sends no mail, a person who signs up is signed in at once and their address stays unproved. See [Set up the instance's mail](../../../self-host/how-to/running/set-up-mail).

An app sees the difference in two places. The `user` an app is given has `emailProved`, true or false, for an end user. And the built-in attribute **`email`** holds the address once it is proved, and is missing before. The address is also on the person as `email` whether or not it is proved, and that one is only what they typed.

So match a rule on the attribute, not on a column you fill from what people typed. A rule `{ allow: "read", when: { column: "owner_email", equals: { attribute: "email" } } }` shows a row only to a person whose proved address is in `owner_email`. An app that filters rows by the `email` on the person, which is only what was typed, shows the rows that carry an address to whoever signed up with it. Rows named by the person's ID, by a group or by an attribute you set are not affected. See [Rule rows by group or attribute](../../../administer/how-to/access/rule-rows-by-group-or-attribute).

A tenant cannot set an attribute called `email` of its own. `PATCH /tenants/{t}/end-users/{id}` answers 400 for it.

`signOut()` ends the sign-in the page's token stands on. At the instance's own address, a member still has the console session, so they stay signed in as staff.

## Roles and bindings

A **binding** gives a **role** to a person, group or service account, at the tenant, at a workspace or at one resource. The role is a set of permissions. Two built-in roles are for apps:

| Role | Permissions |
| --- | --- |
| `portal_reader` | `app:read`, `data:read` |
| `portal_user` | `app:read`, `data:read`, `data:write` |

Neither holds a permission to start a script or a flow, or to read files. A role that does is one the tenant or the repository defines. The Share sheet offers the two built-in roles, as **Read** and **Read and change**.

**Bindings are per resource.** A binding at an app gives the app and nothing else. Each table (`data:read`), script (`run:write`) and flow (`flow_run:write`) the page uses has its own binding. The Share sheet makes the table bindings for you for the tables the app is declared to read. It does not make bindings for scripts and flows.

A person who started a run may read it, with no binding at the run.

## The app-only ceiling

A person who comes to an app, an end user or a member, also at the console's address, holds only the kinds of permission an app needs: `script`, `run`, `flow_run`, `table`, `data`, `data_all`, `file`, `app` and `theme`. Whatever role they are bound to, a permission outside those kinds is not theirs while they are at an app. A binding made too wide cannot hand an end user the tenant's settings or secrets. A binding to `anonymous` gives nothing outside those kinds either, and an operator's access grant does not count at an app's address.

## Row rules

A table's policy decides which rows a person sees, once they may read the table: **open** (everyone sees every row), **owner** (each person sees the rows they own) or **rules** (the table's row rules, person by person). Both portal roles follow it. `data_all` ignores it and is not in the portal roles. When you build an app, remember that you, in `volvel dev`, are the developer, and see every row. See [Decide who sees which rows](../../../console/how-to/data/row-rules).

## Scripts run as the workspace

A script an app starts runs on a worker as the workspace, not as the person. Its own code decides what it may touch, as any script's does. The script can read who started it from `ctx.run.startedBy` and act for that person with `ctx.table(visits).as(ctx.run.startedBy.id)`, so that the table's row rules apply to its reads and writes. Starting the script still needs `run:write` at it.

## Guests

A guest, someone who is not signed in at an app that is open to anyone, can open the page and read the tables that are bound to `anonymous`. A guest cannot start a script or a flow from the app: the instance answers 403, "Sign in to start a script. A run started by someone who is not signed in cannot be read back." A form on a page can start a run for a guest. A guest has no run stream: the page looks at a run every two seconds.

A guest is held to limits by address, so a public app cannot be read as fast as someone likes:

| What | Limit |
| --- | --- |
| Pages | 600 a minute |
| Files | 1,200 a minute |
| API calls | 120 a minute for each route |

See [What an app may load](../../reference/apps/content-policy) for how they are counted.

## What this does not do

- It does not let a code app keep anything in the browser. There is no `localStorage`, `sessionStorage` or cookie.
- It does not let a code app sign a person in by calling the API: a sandboxed page cannot set a cookie. Sign-in is on the tenant's sign-in pages, which `signInUrl()` and `staffSignInUrl()` give.
- It does not let a code app decide an approval. The Approvals widget of an app made in the App Builder can be decided in the app, at every address, by a person who may decide it.
- A binding at the workspace to members does not show in the **Open to** column of the Apps screen.

## How it fits

- [Share an app](../../../console/how-to/apps/share-an-app) makes these bindings from the console.
- [Write an app as code](../../how-to/apps/write-an-app) makes them from the repository.
- [The app client](../../reference/apps/app-client) sends the token.
- [The Apps screen](../../../console/reference/screens/build/published-apps) shows who an app is open to.
