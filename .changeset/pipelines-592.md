---
"@volvel/sdk": minor
---

### For tenant developers

- **SQL Server signs in with Microsoft Entra ID.** An Azure SQL Database, an Azure SQL Managed
  Instance or a SQL Server joined to Azure Arc can be set up with an Entra service principal, by
  a client secret or by a certificate, as well as with a SQL login. Set it through the API:
  `signIn: { kind: "entra-secret", tenantId, clientId }` or `{ kind: "entra-certificate",
  tenantId, clientId }`, with the client secret, or the certificate and its unencrypted private
  key as PEM, as the binding's `password`. A certificate's thumbprint and end date are read from
  it and listed with the binding. **Change** on the source keeps its Entra sign-in as it is.
- **Or as the worker's own Azure identity.** On a source reached by workers only, `signIn: { kind:
  "azure-identity" }` (with the `clientId` of a user-assigned identity) signs in as the managed
  identity of the Azure VM, AKS pod or Container App the worker runs on. Nothing is stored. A
  managed worker says it has none.
- **Test says what went wrong**: a tenant that does not exist, an app the tenant does not have, a
  wrong or expired client secret, a certificate Entra does not take or that ran out, a principal
  the database has no user for (with the `CREATE USER … FROM EXTERNAL PROVIDER` to run), and a
  worker host with no Azure identity.
- **A server that takes only Windows accounts** is now told to allow a SQL login or, if it is in
  Azure or joined to Azure Arc, to give Volvel an Entra sign-in. Windows sign-in (NTLM or
  Kerberos) is not offered.

### For operators

- **The client secret and the certificate stay on the instance.** The control plane asks Entra for
  a token and gives a worker the token only. Each serve is audited as `data_source.served`, now
  with how the source signs in, never the token. A failed task's message is cleaned of the token.
- **The control plane reaches `login.microsoftonline.com` on port 443** for a source signed in to
  as a service principal, through its egress guard. Nothing needs opening, unless the instance's
  outbound traffic is filtered: then allow it. Only the public Azure cloud is reached.
- **Workers need nothing new on their network.** A worker signing in as its own Azure identity
  reaches its host's identity endpoint, as Azure gives it. The task's process is given only the
  token, never the host's identity settings.
