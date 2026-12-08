# Decision 0025: SQL Server signs in with Microsoft Entra ID through a token the control plane fetches; NTLM is not supported, Kerberos waits for 0.13

Status: **accepted** by the owner, 2026-12-07, without NTLM. See "Owner's decision" at the end.

Note, 2026-12-07: the owner decided 0.13.0 is not built. Kerberos (§8) is not planned (#415). A client that signs in to SQL Server only with Windows accounts uses a SQL login, as §8 already says, or Entra ID if the server is in Azure or joined to Azure Arc. Where this record says Kerberos comes in 0.13, read "not planned".
Date: 2026-12-07.
Prompted by: #584, part of 0.12.0 (#414). Built by #592; the console's fields by #598.
Builds on: decision 0001 as amended by 0018 (a worker is given one source for one task, never kept on disk, audited as `data_source.served`), and the OAuth connections' rule that a worker is handed the current access token and never what made it (`apps/control-plane/src/kernel/execution/oauth.ts:1-10`).
Written with: decision 0023 (#582), which chooses the SQL Server driver. This record assumes `tedious`, used directly or under `mssql`, the only driver in pure JavaScript. If 0023 chooses a native driver, sections 5 and 8 are revisited.

## Summary

1. **Built in 0.12:** SQL logins (#591), and **Microsoft Entra ID with a service principal**, by a client secret or by a certificate. The control plane keeps the secret or certificate sealed, fetches a token for the database, and serves the worker **the token only**.
2. **Also built in 0.12, for workers only (decided by the owner):** **the worker's own Azure identity** (a managed identity or AKS workload identity), on a binding that only workers of a pool read (#583). Nothing is stored. The control plane and managed workers on the worker host cannot use it.
3. **Not built:** an access token pasted by a person, and Entra's user-and-password sign-in.
4. **NTLM is not supported**: dropped by the owner, not deferred. It could not be tried, and Microsoft is retiring it. **Kerberos is a 0.13 item**: it needs a native driver or a Windows worker.
5. **One secret per binding, as today.** The binding's config says which sign-in it uses and its settings that are not secret. The one sealed `credential` holds that sign-in's secret: a password, a client secret, or a certificate with its key. Changing the sign-in, the Entra tenant or the client drops the secret, as a changed host does (decision D10).

## Context

| Fact | Evidence |
| --- | --- |
| A binding keeps one sealed value, opened as "password" | `data_source_binding.credential` (`packages/db/src/schema.ts:1180`); `sealRow` / `openRow` (`apps/control-plane/src/kernel/execution/sealed.ts:81`, `:101`) seal and open any string |
| Who set it, and when, is stamped by a trigger | `credential_set_at` (`schema.ts:1184-1186`), migration `0064_credential_set.sql` |
| A worker is served `{ connector, host, port, database, user, schema, ssl, password? }` and the serve is audited without the password | `ServedSource` (`apps/control-plane/src/kernel/data/sources.ts:129-138`), `GET /worker/tasks/:id/source` (`apps/control-plane/src/routes/worker.ts:569-631`) |
| A failed task's message is redacted of what it was given | `taskValues` (`apps/control-plane/src/kernel/execution/served.ts:120`) |
| An OAuth connection's token is fetched and refreshed by the control plane through the egress guard, two minutes ahead; a worker gets the access token alone | `oauth.ts:1-10`, `REFRESH_AHEAD_MS` `:25`, `accessToken` `:421` |
| Managed workers on the worker host are refused link-local addresses, cloud metadata (`169.254.169.254`) among them | `packages/docs/content/self-host/explanation/running/managed-workers-and-isolation.md`, "The firewall" |
| An extract's statement may last up to an hour | `MODEL_STATEMENT_TIMEOUT_MS` (`apps/control-plane/src/config-vars.ts:96-101`), decision 0018 §1 |
| `tedious` 20.4.3 signs in with `default` (SQL login), `ntlm`, `token-credential`, `azure-active-directory-access-token`, `-service-principal-secret`, `-msi-vm`, `-msi-app-service`, `-default` and `-password`. No Kerberos | `tedious/lib/connection.js:327` |
| `tedious` asks Entra for a token only after the server's answer to the login names the token service and the database's identity, and asks with the scope `<that identity>/.default` | `connection.js:2640-2690` (`performSentLogin7WithFedAuth`) |
| `tedious` depends on `@azure/identity` and `@azure/keyvault-keys`: they are installed whether Entra is used or not | `tedious/package.json:61-70` |
| `tedious`'s NTLM is NTLMv2 with no channel binding, and its client nonce comes from `Math.random` | `tedious/lib/ntlm-payload.js:18-80` |

### What was tried

Locally, with `tedious` 20.4.3 and `@azure/identity` 4.14.1 on Node 24, against SQL Server 2022 Developer (16.0.4315.2) on Linux in a container, in a database made for this and dropped after. No Entra tenant and no Windows domain could be reached.

**Each sign-in against SQL Server on Linux, with no domain and no Entra:**

| Sign-in | Answer | Time |
| --- | --- | --- |
| SQL login | signed in | 23 ms |
| `ntlm` (domain, user, password) | `18452` "Login failed. The login is from an untrusted domain and cannot be used with Integrated authentication." The server refused the first NTLM message; there was no challenge to answer. | 12 ms |
| `azure-active-directory-access-token` | `18456` "Login failed for user ''." The token was sent in the login's federated-authentication extension and refused. | 8 ms |
| `azure-active-directory-service-principal-secret` | `18456`, the same, with no call to Entra: the server did not ask for a token | 8 ms |
| `azure-active-directory-msi-vm` | `18456`, the same | 7 ms |

`CREATE LOGIN [CORP\…] FROM WINDOWS` was refused with `15401` (no such Windows user), and `CREATE LOGIN … FROM EXTERNAL PROVIDER` with `37525` ("Azure Active Directory is not configured for this instance"). So neither Windows nor Entra sign-in can be shown working on this server: SQL Server on Linux takes Active Directory accounts only by Kerberos with a keytab, and refuses NTLM from other machines ([SQL Server on Linux: Active Directory authentication](https://learn.microsoft.com/en-us/sql/linux/sql-server-linux-active-directory-auth-overview)). Entra needs Azure SQL, a Managed Instance, or a SQL Server 2022 joined to Azure Arc.

**Entra's token service, from this machine.** A client-credentials request for `https://database.windows.net/.default`, made both with `@azure/identity`'s `ClientSecretCredential` and with a plain `fetch` (a secret, and a certificate's signed assertion built with `node:crypto`), reached `login.microsoftonline.com` and was refused in Entra's words: `AADSTS90002` (no such tenant) in 270 to 460 ms, and `AADSTS700026` (the client has no keys) in 94 ms for a real tenant and an unknown client. So a token is one HTTPS request the control plane can make through `guardedFetch`, and Entra's refusals carry codes Test can turn into words. A real token, and how long it lived, could not be fetched.

**Install size.** `tedious` alone installs 65 MB, 47 MB of it `@azure/*` (`@azure/msal-browser` 20 MB). Entra support adds nothing to what #582 and #596 already carry.

### From documentation (not measured)

- An Entra access token lives 60 to 90 minutes, 75 on average, unless a token-lifetime policy says otherwise ([Access tokens](https://learn.microsoft.com/en-us/entra/identity-platform/access-tokens), "Token lifetime"). The shortest a policy allows is 10 minutes.
- The database checks a token when a connection signs in, and again when a pooled connection is reset; a connection is kept until the client closes it. A long read on one connection is not cut when its token runs out ([All about SQL drivers and access tokens](https://techcommunity.microsoft.com/blog/sqlserver/all-about-sql-drivers-and-access-tokens/4004499)). This is the claim #592 must try (section 4).
- The ODBC driver on Linux signs in to SQL Server with Kerberos through GSSAPI, with a ticket from `kinit` or a keytab, does not renew it, and never falls back to NTLM ([Use integrated authentication](https://learn.microsoft.com/en-us/sql/connect/odbc/linux-mac/using-integrated-authentication)).
- NTLMv1 is removed from Windows Server 2025, the rest of NTLM is deprecated, and Microsoft plans to turn it off by default in the next major Windows Server ([Removed features, Windows Server 2025](https://learn.microsoft.com/windows-server/get-started/removed-deprecated-features-windows-server-2025); [Disabling NTLM by default](https://techcommunity.microsoft.com/blog/Windows-ITPro-blog/advancing-windows-security-disabling-ntlm-by-default/4489526)).

## Decision

### 1. The sign-ins

| Sign-in | Where it signs in | What is stored | In 0.12 |
| --- | --- | --- | --- |
| SQL login (`sql-login`) | control plane and worker | the password | yes (#591) |
| Entra service principal, secret (`entra-secret`) | control plane and worker, by a token | tenant ID, client ID; sealed: the client secret | yes (#592) |
| Entra service principal, certificate (`entra-certificate`) | control plane and worker, by a token | tenant ID, client ID, the certificate's thumbprint and expiry; sealed: the certificate and its private key, as PEM | yes (#592) |
| The worker's Azure identity (`azure-identity`) | worker only, on a workers-only binding (#583) | the client ID of a user-assigned identity, or nothing | yes (#592) |
| Windows, NTLM | | | **never** (owner, 2026-12-07) |
| Windows, Kerberos | worker | a keytab, or nothing on a Windows worker | **0.13** |
| An access token given by a person | | | never |
| Entra user and password | | | never |

Only the `sqlserver` connector takes a sign-in other than its own login. Postgres and MySQL bindings say nothing and keep their password.

### 2. What the binding keeps

- The config (decision 0023's SQL Server schema) gains `signIn`: `{ kind: "sql-login", user }`, `{ kind: "entra-secret", tenantId, clientId }`, `{ kind: "entra-certificate", tenantId, clientId, thumbprint, notAfter }` or `{ kind: "azure-identity", clientId? }`. None of it is secret. `user` moves into it for SQL Server; Postgres and MySQL keep `user` where it is.
- **The one sealed `credential`** holds the secret of that kind, as a string, with the same name and the same trigger. No migration: `config` is JSON, and "set by … on …" keeps working for every kind.
- **A certificate** is given as PEM: the certificate and an unencrypted private key, at most 16 KB. When it is bound, the control plane parses both (`X509Certificate`, `createPrivateKey`), refuses a key that does not match, and keeps the thumbprint (SHA-256) and the end date in the config, so the console can say when it runs out without opening it. A password-protected key or a `.pfx` is refused with how to convert it.
- **`pointsElsewhere`** drops the secret when the sign-in's kind changes, when the tenant ID or client ID changes, and in the cases it has today (host, port, user, encryption turned off). A secret is never offered to a sign-in it was not given for.
- **Entra needs encryption.** A binding with an Entra sign-in has `encrypt` on, and the form does not offer turning it off: a token is never sent unencrypted. Azure SQL refuses unencrypted connections anyway.

### 3. Where the token is fetched: on the control plane

- The control plane signs in to Entra with the client credentials grant at `https://login.microsoftonline.com/<tenantId>/oauth2/v2.0/token`, scope `https://database.windows.net/.default`, through `guardedFetch`, as it refreshes an OAuth connection. A secret is sent as `client_secret`; a certificate signs a client assertion (RFC 7523, `PS256`, `x5t#S256`) with `node:crypto`. `@azure/identity` is not used on the control plane: its requests would go around the egress guard.
- Tokens are kept **in memory**, per binding as it stands (`updated_at`), never written down. A token is served while it has at least the task's time limit plus five minutes left; otherwise a new one is fetched. One fetch at a time per binding.
- **Why not on the worker:** the secret would leave the control plane for every task, and every worker would need to reach `login.microsoftonline.com`. A clinic's worker may reach only the instance and its database. Served from the control plane, the secret stays where the password's key is, and a worker needs nothing new on the network.
- Entra's refusals are turned into words for Test and for a model run: no such tenant (`AADSTS90002`), no such client (`AADSTS700016`), wrong secret (`AADSTS7000215`), expired secret (`AADSTS7000222`), certificate not registered (`AADSTS700027`), and the token service could not be reached (the egress guard's own words). Then the database's own: `18456` with "the principal is not a user of this database: an administrator runs `CREATE USER [<app name>] FROM EXTERNAL PROVIDER` in it".

### 4. A token and a long read

- The worker signs in once, at the start of its task, and reads on that one connection (decision 0018 §3). The database checks the token at sign-in, so a token served with at least the task's limit left is good for the whole task.
- An extract's statement lasts at most an hour, and a fresh token lives at least 60 minutes. Section 3's rule covers the longest extract, unless a token-lifetime policy makes tokens shorter. Then the token is served as it is, and the run record says the token was shorter than the run's limit.
- A worker that must sign in again during a task (a reader that reconnects) asks `GET /worker/tasks/:id/source` again, which it may while it holds the task.
- **#592 must try** that a read outlives its token: on Azure SQL, with a 10-minute token-lifetime policy on the service principal, one read held open for 15 minutes. If Azure ends it, the task's time limit for Entra sources becomes the token's life, and this record is amended.

### 5. What a worker is served

`ServedSource` gains `signIn`, one of:

- `{ kind: "sql-login", user, password }`;
- `{ kind: "entra-token", token, expiresAt }`, for both service-principal kinds. The worker signs in with `tedious`'s `azure-active-directory-access-token`;
- `{ kind: "azure-identity", clientId? }`. The worker signs in with `token-credential` and `@azure/identity`'s `ManagedIdentityCredential`, or `WorkloadIdentityCredential` when `AZURE_FEDERATED_TOKEN_FILE` is set. Never `DefaultAzureCredential`, which also takes whatever the machine's environment and Azure CLI hold.

Never served: a client secret, a certificate, a private key, a refresh token.

- **The audit** `data_source.served` adds `signIn: <kind>`, never the token.
- **`taskValues`** adds the served token or password to what is redacted.
- **Logs**: the worker's reader never logs its config or `tedious`'s debug output. The connection's `debug` options stay off, because `tedious`'s payload debug prints the login.

### 6. The worker's own Azure identity

- Offered only on a binding that only workers reach (#583). The console says: "Only workers of pool `<pool>` running in Azure with this identity can sign in. The instance itself cannot test or browse it except through such a worker."
- A **standalone worker** on an Azure VM uses the VM's identity (IMDS at `169.254.169.254`). On AKS it uses workload identity (a service account with a federated credential, a token file mounted in the pod). In Container Apps or App Service it uses the platform's identity endpoint. `@azure/identity` covers all three.
- A **managed worker** on the worker host cannot: its firewall refuses cloud metadata, by design. The reader says so before it tries: "The worker's Azure identity needs a worker of your own running in Azure. Managed workers have none."
- The **control plane never signs in as its own identity**. It is the operator's, shared by every tenant: one tenant could read what another's grants allowed.

### 7. The network

- **Control plane:** it reaches `login.microsoftonline.com:443` through the egress guard. It is a public address, so nothing is opened by default. An instance whose outbound traffic is filtered must allow it, and the operators' page "What an instance reaches" says so.
- **Workers:** nothing new for a service principal. For the worker's Azure identity, the standalone worker reaches what its Azure host gives it.
- **Clouds:** the public Azure cloud only in 0.12. Government and China clouds have other token addresses (`login.microsoftonline.us`, `login.chinacloudapi.cn`) and database scopes. A `cloud` setting can be added later without changing the stored kinds.

### 8. Windows accounts: no NTLM, Kerberos in 0.13

- **NTLM is not supported.** The owner dropped it (2026-12-07). The reasons, as the spike found them: it is `tedious`'s `ntlm` with a domain, a user and a password, from a Linux worker with no domain join. Writing it is about a day: the secret is a password. But it was not tried end to end, because SQL Server on Linux refuses NTLM from another machine. It needs a SQL Server on Windows in a domain, which this spike could not reach. Its weaknesses would have shipped untried:
  - no channel binding, so a server whose Extended Protection is "Required" refuses it;
  - a client nonce from `Math.random`;
  - a protocol Microsoft is turning off by default.
- **Kerberos** needs GSSAPI, which `tedious` lacks. The ways in, each a week or more:
  - `msnodesqlv8` with Microsoft's ODBC driver 18, unixODBC and MIT Kerberos in a second worker image, with a keytab mounted and `kinit` renewed by the worker. Native code, a second image, and the ODBC driver's licence to clear with `scripts/check-licenses.mjs`;
  - a worker on Windows, signed in as a domain service account with nothing stored. The worker is not built or tested on Windows today;
  - Kerberos added to `tedious` upstream.
- **Kerberos is a 0.13 item** (#415). It starts with a day on a Windows SQL Server in a domain: an Azure VM, a few dollars.
- The binding and the form offer no Windows choice in 0.12. A server that `tedious` answers with `18452` (Windows accounts only) is told, in words, that Volvel signs in to it with a SQL login or, if it is in Azure or joined to Azure Arc, with Entra ID.

## Consequences

- An Azure SQL Database, a Managed Instance or an Arc-joined SQL Server whose administrator gives Volvel an app registration can be read in 0.12, from the instance or from a worker, and the app's secret never reaches a worker.
- A client who signs in to SQL Server only with Windows accounts can use Volvel in 0.12 only if a SQL login is made for it, or through Entra if the server is Azure or Arc-joined; from 0.13 also with Kerberos. NTLM never. The docs say this.
- #591's binding has `signIn` from the start (SQL login only), so #592 adds kinds without reshaping the binding or the form.
- The served source changes shape (`signIn`), so the worker and the control plane change together. A worker of an older release reading a SQL Server would fail anyway: decision 0023's connector advertising keeps tasks off it.
- One more thing is fetched from outside on the control plane, and an instance with filtered outbound traffic needs `login.microsoftonline.com` opened for Entra sources.

## Rejected

- **Fetching the token on the worker from a served secret.** The secret would leave the control plane for every task. Workers would need Entra on their network. It also goes against the OAuth precedent.
- **Serving `tedious` a `TokenCredential` that calls back to the control plane during sign-in.** It would let the scope come from the server, which supports any cloud. But it adds a route a worker calls mid-login for no gain in the public cloud. Reconsider with sovereign clouds.
- **An access token pasted by a person.** It lives 60 to 90 minutes and nothing refreshes it: a binding that stops working within the hour. Not even for Test.
- **Entra user and password (`azure-active-directory-password`).** It fails under multi-factor sign-in and Conditional Access, Microsoft discourages it, and it signs in as a person, not as a service.
- **`DefaultAzureCredential` on a worker.** It takes the first identity it finds, environment variables and Azure CLI among them, so a binding would not say who signs in.
- **The control plane's own managed identity.** It is the operator's, shared across tenants.
- **Several sealed columns, or a sealed JSON of every secret.** One secret per kind fits the one column, its trigger and "set by … on …", with no migration.
- **NTLM, in any release.** Cheap to write, but it could not be tried, and it would ship a protocol on its way out with no channel binding. Dropped by the owner.

## Owner's decision (2026-12-07)

> "Accept, except skip the NTLM support, SQL Auth and OAuth based authentication should exist for 0.12.0 Kerberos can be a 0.13.0 item."

On the questions this record put to the owner, as recommended, except NTLM:

1. **The worker's Azure identity is in 0.12.** The owner runs #592's test by hand on the owner's own Azure account.
2. **NTLM is not supported**: dropped, not deferred. **Kerberos is a 0.13 item** (#415).
3. **The public Azure cloud only** in 0.12.
4. **A certificate as unencrypted PEM only**, with the `openssl` line for `.pfx` in the form.

So 0.12 has:
- SQL logins (#591);
- the Entra service principal, by a secret or a certificate (#592);
- the worker's own Azure identity (#592).

Never:
- NTLM;
- an access token pasted by a person;
- Entra user and password.
