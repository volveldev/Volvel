---
title: Connect a MySQL or SQL Server database as a data source
description: "Give Volvel a read-only user in a MySQL or SQL Server database, connect it as a data source, sign in to SQL Server with a SQL login or Microsoft Entra ID, and test it."
subjects: [data-sources, mysql, sqlserver]
---

## Connect a MySQL or SQL Server database as a data source

By the end you will have connected a MySQL or SQL Server database you already have as a data source, tested it, and browsed its tables. Volvel reads MySQL and SQL Server sources and does not write to them: extracts copy their tables, and the source's page, widgets and the assistant read their rows. A PostgreSQL database is connected the same way, and can also be written: see [Connect a Postgres database as a data source](connect-a-data-source).

Fernhill's sandbox has one of each. `vetsupply` is VetSupply's catalog, in the supplier's MySQL, which the instance reaches. `lab` is Riverside's lab analyser, on SQL Server in the clinic, which only the clinic's worker reaches: for a database like that, see [Read a source only your own workers reach](read-a-source-only-workers-reach).

## Before you start

- You hold `data_source:write` to connect a source, and `resource:write` to declare one. `workspace_admin` has both. See [SQL and data source permissions](../../../administer/reference/queries/sql-and-source-permissions).
- MySQL 8.4 or later, or SQL Server 2017 or later (Azure SQL Database and Azure SQL Managed Instance included). Each is always reached encrypted.
- The database's administrator has made a user for Volvel that may only read, as below.
- The instance reaches the server. It refuses private, loopback and link-local addresses unless its operator allows them with `EGRESS_ALLOW`.

## Make a user that may only read

Volvel never writes to these sources, and the user is what holds it to that in the database. For MySQL, its administrator runs:

```sql
CREATE USER 'vetsupply_reader'@'%' IDENTIFIED BY '…';
GRANT SELECT, SHOW VIEW ON vetsupply.* TO 'vetsupply_reader'@'%';
```

For SQL Server, with a SQL login:

```sql
CREATE LOGIN lab_reader WITH PASSWORD = N'…';
USE lab;
CREATE USER lab_reader FOR LOGIN lab_reader;
ALTER ROLE db_datareader ADD MEMBER lab_reader;
```

An extract of a SQL Server table reads it as one moment only when the database allows snapshot reads. Ask its administrator for `ALTER DATABASE lab SET ALLOW_SNAPSHOT_ISOLATION ON`: without it, the source's page and each run say that a copy may mix rows changed during it.

## Declare it

Fernhill's repository declares both sources (`platform/vetsupply.data_source.yaml` and `platform/lab.data_source.yaml`):

```yaml title=platform/vetsupply.data_source.yaml
schemaVersion: 1
body:
  connector: mysql
  description: "VetSupply's catalog database, which Fernhill's account may read: every product, what it costs now and each price it has had. Volvel reaches it directly and only reads it. The orders are not here: supplies/ lands them from VetSupply's API."
```

`connector` is `mysql` or `sqlserver`. To declare one in the console instead, open **Data**, then **Data sources**, press **Declare source**, choose **MySQL** or **SQL Server** in **What kind of database it is**, then **Save draft** and **Deploy**. A source appears on **Data sources** once its declaration is deployed.

## Connect it

:::steps
1. Open **Data**, then **Data sources**, and press **Connect** on the source's row. The form says first "Volvel reads MySQL sources and does not write to them. Extracts, browsing, widgets and the assistant read it; nothing writes to it." (or SQL Server).
2. Fill in **Host**, **Port** (3306 for MySQL and 1433 for SQL Server when empty) and **Database**. A MySQL database is also the schema whose tables are offered. For SQL Server, **Schema** is `dbo` when empty. A named instance of SQL Server has no instance name here: give its port.
3. For MySQL, type **User** and **Password**. For SQL Server, choose **Sign in with** (see [Sign in to SQL Server](#sign-in-to-sql-server)); with **SQL login**, type the login and its password. A password or a secret is stored sealed and never shown again.
4. **Check the server's certificate** starts at **Yes**. Choose **No** for a server whose certificate a public authority did not sign, such as a self-signed one: the connection is still encrypted, without checking the certificate.
5. Leave **Reached by** at **This instance**. Leave **Worker pool** empty unless the source's extracts run on a pool of your own workers.
6. Press **Connect <path>**, then **Test**. **Health** says **Reached** with the time the answer took.
7. Open the source by its name. Its tables are listed on the left and the rows of the chosen one on the right, with "Volvel reads MySQL sources and does not write to them. Its rows are shown here, not changed."
:::

## Sign in to SQL Server

**Sign in with** offers:

| Choice | What it takes |
| --- | --- |
| **SQL login** | A SQL login and its password. The server must allow SQL logins (mixed mode). |
| **Entra service principal, secret** | An app registration's **Directory (tenant) ID** and **Application (client) ID**, and one of its client secrets: the secret's value, not its ID. |
| **Entra service principal, certificate** | The same IDs, and a PEM file with the certificate and its unencrypted private key, at most 16 KB. |
| **The worker's Azure identity** | Only while **Reached by** is **Workers only**: the managed identity of a worker of your own running in Azure. **Identity's client ID** names a user-assigned one; empty, the machine's own. Nothing secret is stored. |

Microsoft Entra ID works with Azure SQL Database, Azure SQL Managed Instance and a SQL Server joined to Azure Arc, in the public Azure cloud. The database must know the app or the identity: its administrator runs `CREATE USER [<app or identity name>] FROM EXTERNAL PROVIDER`, then `ALTER ROLE db_datareader ADD MEMBER [<name>]`. Windows accounts (NTLM or Kerberos) are not offered. Each fault Entra can give, and its words, is in [Data sources](../../reference/screens/data/data-sources#sql-server-with-microsoft-entra-id).

## From a terminal or CI

`volvel sources bind` takes each kind's own settings:

```bash
printf '%s' "$VETSUPPLY_PASSWORD" | volvel sources bind vetsupply \
  --tenant fernhill --workspace sandbox \
  --host db.vetsupply.example.com --database vetsupply --user vetsupply_reader --password-stdin
```

For SQL Server, `--sign-in sql-login` (the default) takes `--user`; `--sign-in entra-secret` and `entra-certificate` take `--entra-tenant` and `--client-id`, with the secret piped in or a file. `volvel sources test vetsupply` tests it. Every setting is in [Flags, environment and exit codes](../../../develop/reference/command-line/flags-and-exit-codes#the-settings-of-sources-bind).

## The result

The source's row shows **Reached**, and its page lists the tables. An extract can now copy a table: see [Copy a data source's table](../../../develop/how-to/pipelines/copy-a-data-source-table). Each kind's column types and what they become are in [Data source kinds and types](../../reference/queries/data-source-kinds-and-types).

## If it does not work

- **"The data source "…" refused the user name or password."** (MySQL) or **"…refused the SQL login or its password."** (SQL Server) Press **Change** and type it again.
- **"The data source "…" does not let its user connect from Volvel's address."** The MySQL user was made for another host. Make it for `'%'`, or for the instance's address.
- **"The data source "…" takes only Windows sign-ins, which Volvel does not use."** Ask the administrator to allow SQL logins and make one, or, in Azure or joined to Azure Arc, to give Volvel an Entra sign-in.
- **"The data source "…" could not be reached at <host>, port <port>. Check its address and port: a named instance of SQL Server is reached by its own port."** Give the instance's port, not its name.
- **"…does not accept encrypted connections, and Volvel reaches MySQL only encrypted. Turn TLS on at the server."** or **"…does not offer encrypted connections, which Volvel always uses for SQL Server."** There is no unencrypted choice for these kinds.
- **"…sent a certificate that could not be checked…"** Choose **No** in **Check the server's certificate**, or give the server a certificate a public authority signed.
- **"The data source "…" has no database by that name, or its SQL login may not open it."** Correct **Database**, or make the login a user in it.
