---
title: What an instance reaches
description: "What an instance and its workers connect to, which setting opens an internal address for which of them, and why it needs no internet to run."
subjects: [security, install]
---

An instance opens no connection you did not configure. It runs with no route to the internet.

## The idea

The connections an instance makes are to your Postgres, your object store, and the systems a tenant has chosen: connections, data sources, an identity provider, a Git remote. It sends no telemetry, makes no update check and no license check. It sends mail only when `SMTP_URL` is set, and OpenTelemetry only when an endpoint is named.

Installing is different: images are pulled or built, and a build fetches packages. See [Install where there is no internet](../../how-to/running/install-offline).

## Two lists, for two things

An address that a tenant chooses can be reached by the instance, or by a worker. Each has its own guard, and its own list.

| | What it holds | Opened by |
| --- | --- | --- |
| The control plane, for a tenant | An identity provider's settings and endpoints, a Git remote, a data source, an OAuth connection's token address, and a hostname a tenant registers, to check it. | `EGRESS_ALLOW` |
| A script on a worker | Anything a script calls. | The worker host's firewall, opened by `WORKER_EGRESS_ALLOW` |
| An extract on a worker | The data source an extract model copies, read by the tenant's own worker. | The worker host's firewall, opened to that tenant's worker alone by `WORKER_SOURCE_ALLOW` |

**The instance's guard.** It refuses an address that is loopback, private, link-local (cloud metadata included), shared or reserved, and says so. It checks the address actually connected to and every redirect (10 seconds to answer, 5 redirects). To let it reach an internal Git server, an identity provider or a database on your network, list it in `EGRESS_ALLOW`, comma separated, as networks or host names:

```bash
EGRESS_ALLOW=10.20.0.0/16,git.internal,192.168.1.40
```

A name in the list is allowed whatever it resolves to. A network is allowed for any name that resolves into it.

**The worker host's firewall.** It refuses a script every private, loopback, link-local and special address, and the worker host's own, except the control plane's port and the name servers' port 53. To let scripts reach an API inside your network, list it on the worker host in `WORKER_EGRESS_ALLOW`, in the same form. It is empty unless you set it, and it needs the `NET_ADMIN` capability. See [Workers, users and what a script can reach](managed-workers-and-isolation).

**A data source read by a worker.** An extract model's rows are read by the tenant's worker, not the control plane. A standalone worker reaches what its own network reaches. On the worker host, a source on a private address is opened only when it is inside `WORKER_SOURCE_ALLOW`, only to the worker of the tenant that bound it, and only on the source's port. Apps' reads of a source, its table list and its health check stay on the control plane, behind `EGRESS_ALLOW`, unless the source is connected as reached by workers only: then a worker of its pool reads all of it, and the control plane never connects to it. See [Workers, users and what a script can reach](managed-workers-and-isolation#a-tenants-data-sources).

Everything else a tenant's systems are asked, such as posting a failure alert or trying a connection, is done by a worker, not the control plane.

## OAuth connections

A member authorizes an OAuth 2.0 connection once in the console, and the instance keeps its tokens and refreshes them. Two things follow for you:

- The provider sends members back to one address, `<PUBLIC_URL>/api/v1/oauth/connections/callback`. Each app a tenant registers with a provider must list it, so `PUBLIC_URL` must be the address members' browsers use.
- The control plane calls the provider's token address, to exchange the code and to refresh. That goes through the guard: a provider inside your network must be in `EGRESS_ALLOW`.

Workers are handed the current access token, never the refresh token or the client's secret.

## SQL Server with Microsoft Entra ID

A SQL Server data source can sign in as a Microsoft Entra service principal, with a client secret or a certificate. The control plane asks Entra for the token, at `login.microsoftonline.com` on port 443, through the guard. It is a public address, so nothing needs opening, unless the instance's outbound traffic is filtered: then allow `login.microsoftonline.com:443` for the control plane. Only the public Azure cloud is reached.

A worker reading such a source is handed the token, never the secret or the certificate, so a worker needs nothing new on its network.

A source can also sign in as the worker's own Azure identity, on a binding that only workers reach. The token then comes from the Azure host the standalone worker runs on: the VM's identity endpoint, AKS's workload identity, or Container Apps' identity endpoint. Managed workers on the worker host have no such identity: their firewall refuses cloud metadata. The control plane never signs in as its own identity, which is shared by every tenant.

## What is not guarded

For a data source, the guard checks the host before each pool connects. A name that answers differently a moment later is not checked again.

Related: [Hardening](security-hardening), [Settings](../../reference/settings).
