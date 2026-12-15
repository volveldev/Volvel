---
title: Data sources
topic: data-sources
description: "Every control, state and permission of the Data sources screen and of a source's own page: declaring, connecting, testing, changing and removing a PostgreSQL, MySQL or SQL Server database, and the network and health rules that apply to it."
subjects: [data-sources, postgres]
moved_from:
  - data/data-sources
---

The **Data sources** screen lists the databases outside Volvel that a workspace reads, and writes when they are PostgreSQL. A data source is two things. It is **declared** by a resource of the workspace, which gives it a path and says what it is for. It is **connected** in each workspace, with an address, a database, a user and a password, so that a dev workspace and its production workspace can point at different databases. The address and the password are set on this screen, never in the repository. Rows are read and written in the database itself, and Volvel never changes the database's structure.

The screen is reached from **Data**, then **Data sources**. F1 (**Help for this page**) opens the help topic `data-sources`. A source's own page has no topic of its own. The declaration says which kind of database it is, its `connector`: `postgres` (PostgreSQL), `mysql` (MySQL 8.4 and later) or `sqlserver` (SQL Server 2017 and later). Its connection here is made for that kind.

::screenshot{name=console/data-sources-list alt="The Data sources screen: one source with its purpose, where it points, who uses it, its password and its health."}

## The list

The list fills the work area, as [Scripts](../build/scripts) does. **Declare source** and **Connect database** are beside the title. A search box and the chips **All**, **Not set up**, **Failing** and **Breaks an extract**, each with its count, are above the list. **Failing** keeps the sources whose last check failed; a source that no worker checked is not failing. **Breaks an extract** keeps the sources with a change that breaks an extract. The choice is in the address (`show`). The ⓘ beside the title says what the list is. The list is a table. On a narrow window the columns **For**, **Points to**, **Used by** and **Secret** give way; **Source**, **Health** and the actions stay.

| Column | What it shows |
| --- | --- |
| **Source** | The source's path. A link to its page when it is connected, plain text when it is not. The tag **Arrives with the next promotion** marks a source declared by the linked workspace and not yet deployed here: it can be connected here before it arrives. A tag says its kind, **PostgreSQL**, **MySQL** or **SQL Server**. A source with a change that breaks an extract has the link "A change breaks an extract" (or "<N> changes break extracts") to its page. |
| **For** | What the declaration says the source is for. |
| **Points to** | "<database> on <host>, as <user>": a SQL Server source signed in to with Entra says "as a Microsoft Entra app" or "as the worker's Azure identity", with **App <client ID>** or **Identity <client ID>** on the line below. Then, for a source reached by workers only, 'Read by workers of the "<pool>" pool', with "· <n> online", "· no worker online since <time>" or "· no worker has ever connected"; for one Volvel reaches whose pool is not the default, 'Its extracts are read by workers of the "<pool>" pool'. The pool links to it on the Workers page. Then or the pill **Not set up here** when it is not connected. A source connected for another kind of database than its declaration now says shows why it is not used: 'The data source "<path>" was set up here for <kind>, and is now declared as a <kind> database. Set it up again under Data sources: nothing is sent to it until then.' |
| **Used by** | Up to three resources that use it (scripts and code models that declare it, and extracts that copy one of its tables), each a link, then "and N more" linking to the source's page. "Nothing deployed uses it", "Reading…", or "Could not be read". |
| **Secret** | What the source keeps sealed for how it signs in: **Password stored**, **Client secret stored** or **Certificate stored**; **None** when it is connected without one; **None needed** for the worker's Azure identity; empty when it is not connected. The secret itself is never shown. |
| **Health** | For a connected source: **Not tested**, **Reached** with how long the answer took and "tested <time ago>", or **Failed** with "tested <time ago>" and the whole reason under it. A source reached by workers only shows **Not checked** while no worker of its pool is online ("No worker of the "<pool>" pool online since <time>", or "…has ever connected"), or when no worker took its last check: not checked is not failing. A failure found before is said under it, as "Failing before: <reason>". |

Select a row to open its inspector beside the list (`?item=`). On a phone, it opens as a sheet. The inspector is headed **Data source** and titled with the source's path. It shows the description, **Kind**, **Points to**, and for a connected source **Read by**, **Health** and **Secret**, then **Used by**. Its button, **Open data source**, opens the source's page. A source that is not connected has no page, so its button is **Connect**.

### Folders

The list shows the data sources in the workspace's folders. A folder is a part of a path: the data source `lab/results` is in the folder `lab`. Each folder is a row with its icon, its title, its path and the number of data sources in it. A folder without a title shows the last part of its path. A folder that holds no data sources is not in the list. The data sources that are in no folder come last.

The folders are open at first. Press a folder's row to close it or open it. With :kbd[Alt], a click also opens or closes the folders in it. With the keyboard, :kbd[→] opens a folder, and :kbd[←] closes it or goes to the folder above it. The list keeps the closed folders for this browser tab, so a reload keeps them closed. Over the list, **Your order** and **A–Z** set the order of the data sources in each folder. **A–Z** changes your view only. **Expand all** or **Collapse all** opens or closes every folder. A search shows the data sources that match in their folders, and it finds a data source by the title of its folder too. A folder's **⋯** has **Open folder**, which opens the folder's page on [All resources](../build/resources#a-folders-page), and **Declare source in** and the folder's title. In a dev workspace, with `resource:write`, it then has the actions on a folder: **Edit folder…**, **Move or rename…** and **Delete folder…**. See [A folder's actions](../build/resources#a-folders-actions). A folder in the breadcrumb of a page opens this list at that folder (`?folder=`): the folders above it open, and its row is marked and scrolled to.

### Row actions

**Connect**, and **Set up again**, stay in view: the source is not used until then. The other actions show when you point at the row or move the focus to it, and on a touch screen all the time. **Remove from here** is in the row's **⋯**. The actions are not Tab stops: move to a row with the arrow keys, then along its actions with :kbd[→] and :kbd[←].

| Action | Shown for | What it does |
| --- | --- | --- |
| **Edit** | A source some resource of the workspace declares | Opens the resource editor of the declaration. |
| **Connect** | A source that is declared and not connected | Opens **Connect <path>**, with the same fields as **Connect database**. |
| **Test** | A connected source | Reaches the database with the smallest question there is. The button reads "Testing…" while it runs. A notice says "<path>: reached." or "<path>: <reason>", and **Health** is updated. A source reached by workers only is tested by a worker of its pool: past a second the button reads "Asking a worker of the "<pool>" pool…", and it waits up to 30 seconds. With no worker of the pool online it says so at once: 'No worker of the "<pool>" pool is online to read "<path>" (last seen <time>). Start one, then try again.' A worker that could not reach the database says so in the database's own words, after 'A worker of the "<pool>" pool tried to reach <path>:'. |
| **Change** | A connected source | Opens **Change <path>** with what the source is now. For a source connected for another kind of database than its declaration says, the button is **Set up again** and opens **Set up <path> again**, with the fields of the kind it is now. |
| **Remove from here** | A connected source | Asks "Remove from here?": "Remove "<path>" from here? Scripts that use it will fail until it is set up again. Nothing in that database changes." The declaration stays and the source goes back to **Not set up here**. |

### Declare source

**Declare source** opens the resource editor "New data source": **Path of the new data source**, **What kind of database it is** (**PostgreSQL**, **MySQL** or **SQL Server**), **What it is for** (optional), then **Save draft**. Changing the kind of a deployed source means connecting it again in each workspace. A saved draft adds **Name and path**, **Delete draft** and **Deploy**, whose menu offers **This change only** and **Review all drafts**. A source is listed on this screen once its declaration is deployed. It needs `resource:write`: without it the button is disabled and its tooltip names the permission.

### Connect database and Connect

**Connect database** connects a declared source and **Connect** does so for the row it is on, with its path already in. The fields are those of the kind of database it is declared as. For MySQL and SQL Server the form first says "Volvel reads <kind> sources and does not write to them. Extracts, browsing, widgets and the assistant read it; nothing writes to it." The same form is used by **Change**, **Set up again**, and the extract editor's **Connect** on a source that is not set up. The fields take:

| Field | What it takes |
| --- | --- |
| **Source** | Only in **Connect database**. A choice of the sources a resource of the workspace declares, each with its purpose. Connecting one that is already connected replaces its details. |
| **Host** | The database server's name or address, up to 255 characters. |
| **Port** | 1 to 65535. When empty: 5432 for PostgreSQL, 3306 for MySQL, 1433 for SQL Server. There is no SQL Server instance name: give the instance's port. |
| **Database** | Up to 63 characters for PostgreSQL, 64 for MySQL, 128 for SQL Server. A MySQL database is also the schema whose tables are offered. |
| **Schema** | Not for MySQL. The schema whose tables are offered, letters, digits and underscores, starting with a letter or an underscore, up to 63 characters (128 for SQL Server). `public` when empty, `dbo` for SQL Server. |
| **Sign in with** | SQL Server only. **SQL login** (the start), **Entra service principal, secret**, **Entra service principal, certificate**, and, only while **Reached by** is **Workers only**, **The worker's Azure identity**. The line under it says what the chosen one is. Choosing one shows its own fields below and keeps the focus on the choice. The worker's Azure identity chosen on a source this instance reaches is refused at the field: "The worker's Azure identity signs in only from a worker of your own running in Azure: set Reached by to Workers only, with the pool of those workers." |
| **User** | Up to 63 characters for PostgreSQL, 32 for MySQL. For SQL Server's SQL login it is **SQL login**, up to 128 characters. |
| **Password** | Optional, up to 1,000 characters. Stored sealed, never returned and never shown again. In **Change**, a stored one is shown as "Stored · set <time ago> by <who>" with **Replace**, as every stored secret is; a client secret the same way, and a certificate by its thumbprint, its end date and who set it when. Empty keeps the stored one when the address is unchanged. |
| **Directory (tenant) ID** and **Application (client) ID** | An Entra service principal's, from the app registration's Overview: the tenant as a GUID or its domain (`contoso.onmicrosoft.com`), the app as a GUID. Anything else is refused at its field, "Not a GUID or a domain. …" or "Not a GUID. …", and nothing is sent. |
| **Client secret** | **Entra service principal, secret**: one of the app's client secrets, its value and not its ID. Asked for when none is stored ("Type one of the app's client secrets: the app signs in with it."). Stored sealed and never shown again. |
| **Certificate** | **Entra service principal, certificate**: a file with the certificate and its unencrypted private key, as PEM (at most 16 KB). Its line breaks are kept; its text is never shown. A stored one is listed by its SHA-256 thumbprint and when it runs out, and a file is chosen only to replace it. |
| **Identity's client ID** | **The worker's Azure identity**: optional, a user-assigned identity's client ID. Empty: the machine's system-assigned identity. Nothing secret is stored. |
| **Encrypt the connection** | PostgreSQL only. **Yes** or **No**. It starts at **Yes**. Yes checks the server's certificate against the public certificate authorities: a database with a private authority or a self-signed certificate needs **No**. |
| **Check the server's certificate** | MySQL and SQL Server, which are always encrypted, never plain. **Yes** or **No**. It starts at **Yes**, which checks the certificate; **No** encrypts without checking it, for a server whose certificate a public authority did not sign. Changing a connected source to **No** drops its stored password or secret, and the line under the choice says so. |
| **Reached by** | **This instance** (the start): Volvel connects to it itself, behind its egress guard. **Workers only**: only a worker on the database's own network reaches it, such as a clinic's server that only a worker in the clinic reaches. Volvel then never connects to it: its tables, rows, **Test** and health go through a worker of its pool, and it is read-only. |
| **Worker pool** | Optional. The pool of workers that reads it in this workspace, for its extracts and, when only workers reach it, everything else: lowercase letters, digits and dashes, not `default`. Empty: the pool its declaration's `worker:` names, else the default pool. Dev and production can name different pools. |

The dialog's button is **Connect <path>** or **Connect database**. When it works the notice says "<path> was connected."

### Change

**Change <path>** has the same fields, filled in with what the source is now, except its password or secret. It says "Leave the password empty to keep the stored one. It is dropped when the host, port, user or way of signing in changes or encryption is turned off: then type it again. Scripts that use it read the new details at once." (for SQL Server and MySQL, "the certificate is no longer checked"; for an Entra service principal, "client secret" or "certificate" in place of "password").

- The stored password or secret is dropped when the kind of database, the host (compared without regard to capitals), the port, the user, the way of signing in, or an Entra sign-in's tenant or application changes, or when encryption is weakened: **Encrypt the connection** from **Yes** to **No**, or **Check the server's certificate** from **Yes** to **No**. Before it is saved, a line under the fields says what changed and what to give again, such as "The host changed, so the stored password will not be sent there. Type the password again." or "How it signs in changed, so the stored password will not be sent there. Type the client secret." Saving without it is refused with the same words, and the API refuses the same way.
- **Remove the stored password** is shown when one is stored, for a sign-in that takes a password. It is for a database that lets the user in without one, and it cannot be ticked while a new password is typed ("Either type a new password or remove the stored one, not both.").
- A successful change says "<path> was changed.", closes the connection pool and forgets the last test result. Turned to **Workers only**, it adds that Volvel no longer connects to it, that a worker of its pool reads its tables, **Test** and health once one is online, and that it is read-only; a worker is asked to read its tables. Turned back, it says Volvel connects to it itself again. The tables a worker read are kept either way.

### States of the list

| State | What you see |
| --- | --- |
| Empty | "No data sources yet", "Connect a PostgreSQL, MySQL or SQL Server database you already have. Its tables can then be browsed here and used by scripts.", with **Declare source** and **Connect database**. |
| Read only | "You can see this workspace's data sources, not change it. It needs `data_source:write`." **Declare source**, **Connect database**, **Connect**, **Test**, **Change** and **Remove from here** are disabled. **Edit** needs `resource:write` and is disabled without it. |
| Not loaded | The error with **Try again**. |

## A source's page

A connected source's name opens its page at `sources/<path>`. It fills the window like a table's page. The title is the source's path, with the buttons **Test**, **Change** and **Remove from here** (which returns to the list); the breadcrumb's **Data sources** goes back to the list. Its description says the rows are read and written in the database directly, and that Volvel does not change its structure. For a MySQL or SQL Server source, it says Volvel reads the rows there directly and does not write to them.

Beside the name, **About this source** says its state (**Reached**, **Failed**, **Not checked**, **Not tested** or **Not set up here**) and its **Last copy**, then **More about it**, which opens the rest:

| Fact | What it says |
| --- | --- |
| **State** | Its health in full, as the list's **Health** column says it: when it was tested, and why it failed or is not checked (a failure the page says in a notice below is not repeated here). |
| **Last copy** (beside the name) | The last run of an extract that copies one of its tables: how it ended, when (a link to the run), and which extract. "Running" or "Queued" while one goes, "Never copied" before any has run, and "No extract copies it." with **Create an extract**, which opens New model with the source chosen. |
| **What it is** | Its kind (**PostgreSQL**, **MySQL** or **SQL Server**) and where its declaration is kept, **In the repository** or **In the console**. |
| **Points to** | "<database> on <host>:<port>, as <user>", and whether the connection is encrypted: "Not encrypted", "Encrypted, its certificate not checked" or "Encrypted, its certificate checked". |
| **Reached by** | "This instance, directly" (with the pool its extracts run on, when it is not the default), or "Only workers, read-only" with "Read by workers of the "<pool>" pool", linked to the pool on **Workers**. Whether a worker of it is online is said beside its tables. |

**A change that breaks an extract** is said above the tables, in the words the extract's and the model's editors, a pipeline's page and the failure alert use: what changed, that the extract's next run will fail, the models downstream it would break with Postgres's error, and what to do. Each links to the table (**Open <source>.<table>**), the extract and the models it breaks. Past one, the rest are under "and N more changes that break an extract". In the list of tables, such a table says "A change breaks an extract".

Its tables are listed on the left, and the chosen one is in the address as `?item=<table>`. A name with a space, a dash or a mark is opened by its encoded name. Over the chosen table, three views, in the address as `?view=`:

- **Rows** (`rows`, the start): its rows, see [Data source rows](../../queries/data-source-rows). What a read-only table says (why its rows are not changed) is under the rows, beside "<N> rows on this page". For a source reached by workers only, a worker of its pool reads them as you browse, read-only.
- **Schema and history** (`schema`): its columns as a worker last read them, each with its type in the source, the column type it becomes ("left out" when none takes it), "may be empty", "key", and its last change; when it was read and what asked (a deploy, an extract's run, the schedule, a person), with "It may have changed since: read it again to know." when that was more than a day ago (or longer than the schedule's hours); **Read again**, which asks a worker to read this table alone; and its **History**: each version with the day it was found and its changes, newest first, a change that breaks an extract in red, and **Show older changes**. A table no worker has read says "Not read yet", with **Read it**. A table not found at the last read says so.
- **Extracts** (`extracts`, with how many copy the chosen table): the extracts that copy the chosen table, then **Copying its other tables**. Each links to the model editor and says what starts it ("On schedule …", "When its inputs change", "By hand"); its last copy, with how it ended, when, **Open the run**, the rows read and written ("15 rows read, 12 new and 3 changed"), the window an incremental read took, how the read was one moment ("One moment (snapshot)", or "Row by row (read committed): rows changed during the copy may be mixed" for a SQL Server database that allows no snapshot read), and why it failed; and **Downstream**, "<N> models read it", which opens the extract on its pipeline's page. A draft's extract says "Not deployed yet, so never run". With none: "No extract copies it" and **Create an extract**.

A source that could not be listed still shows the tables a worker last read, with their schema and extracts.

| State | What you see |
| --- | --- |
| Not set up here | **State** says **Not set up here**, and a notice says nothing reads it here and its extracts' runs fail until it is connected on **Data sources**. |
| Loading, or the source could not be reached | The page's loading state, or a notice with the reason and **Try again**. A database that does not support SSL while **Encrypt the connection** is **Yes** gives the notice 'The data source "…" does not accept encrypted connections. Turn Encrypt off for it, or turn SSL on at the server.', and **Test** says the same. |
| A reader | **Test**, **Change** and **Remove from here** are off, as they are on the list, and the reason shows when you point at them. |
| A SQL Server database that does not allow snapshot reads | A notice above its extracts, in **Extracts**: "This database does not allow snapshot reads, so a copy may mix rows changed during it. Ask its administrator to allow them: ALTER DATABASE [<database>] SET ALLOW_SNAPSHOT_ISOLATION ON." An extract's last copy does not say it again unless its run said something else. |
| The schema has no tables | "No tables found": "The database was reached, but the schema it is connected to has no tables." |

### A source reached by workers only

Its page never reaches the database itself. Its description says it is reached only through a worker of its pool, and that Volvel never connects to it or writes to it. Over the tables, 'Read by workers of the "<pool>" pool' with how many are online, or since when none is, the pool linking to it on the Workers page; then "Tables as a worker of the "<pool>" pool read them <time ago>." with **Read the tables again**, which asks a worker to read them; while it goes, 'Asking a worker of the "<pool>" pool to read the tables of <path>…', and the same notices as the extract editor's when no worker answered or the worker could not read the source. Before any worker has read them: "No tables read yet". The chosen table shows its rows, read by a worker of its pool as you browse, with "Reached only through a worker: read-only." said once over them. No row can be added, changed or deleted: there is no button for it, and the API refuses each with `409 source_read_only`.

| State | What you see |
| --- | --- |
| Waiting for a worker | Past a second, "Asking a worker of the "<pool>" pool…" under the rows. A read waits up to 30 seconds for a worker. Leaving the page, or asking for another page, stops waiting. |
| No worker online | At once, with no wait: 'No worker of the "<pool>" pool is online (last seen <time>).', then 'Start one (see the "<pool>" pool on Workers), or try again.', with **Try again**, and the tables still shown with their age: 'Shown meanwhile: the tables as a worker read them <time ago>.' It is said once, for the table list and the rows together, and **Try again** asks both again; the rows say 'The rows are shown once a worker of the "<pool>" pool answers.' A widget fed by the source and the assistant say the same. |
| No worker answered | A worker of the pool is online and none took the read in 30 seconds: the same notice, in the words 'No worker of the "<pool>" pool answered in 30 seconds to read the data source "<path>". Start a worker for it, then try again.' Workers of the pool online that do not read the database's kind say to upgrade them. |
| The worker could not reach it | 'A worker of the "<pool>" pool tried to read <path>, and could not', the database's own words (cannot connect, refused), and that the worker reaches it from its own network. |
| A column or table gone | 'A table or a column of "<path>" is gone or changed since a worker last read its tables. Read the tables again, then try again.', with **Read the tables again**. The API answers `409 source_changed`. |
| A long answer | A worker gives at most 200 rows and 256 KB at a time: past that, the page offers the next rows as usual. A value longer than 16 KB is cut, and ends with "… (cut: <n> characters in all)". |

Identical reads of the source in the same 30 seconds share one worker's answer: who may read the source is checked for each person before an answer is shared. A widget, a query input and the assistant read it the same way as the page. Its rows are kept only until 30 seconds after the read ends.

## What a source can be

- **PostgreSQL, MySQL or SQL Server.** The connector is `postgres`, `mysql` or `sqlserver`. MySQL and SQL Server are read, never written: a table's page says "Volvel reads SQL Server sources and does not write to them. Its rows are shown here, not changed.", and a write through the API is refused with `source_read_only`. An instance that does not read a kind yet answers its **Test**, tables and rows with "This instance does not read <kind> data sources yet."
- **SQL Server signs in with a SQL login or with Microsoft Entra ID.** The connect form's **Sign in with** offers each (see [SQL Server with Microsoft Entra ID](#sql-server-with-microsoft-entra-id)). A SQL login and its password are kept as any source's password is, and a wrong one is said as 'The data source "…" refused the SQL login or its password.'  Windows accounts (NTLM or Kerberos) are not offered: a server that takes only Windows accounts is told to allow a SQL login or, in Azure or joined to Azure Arc, to give Volvel an Entra sign-in.
- **Base tables only.** Views are not listed. The tables are those of the one schema named when it was connected.
- **Types.** A column of type text, integer, number, boolean, timestamp, date, JSON or UUID is shown and can be written. A column of any other type is shown as its database type and cannot be written.
- **Keys.** A table with a single-column primary key can have its rows changed and deleted. One without says "This table has no primary key, so rows can be added but not changed or deleted."
- **Not offered here.** There is no screen for a source's views, for CSV export, saved views, totals or deleting several rows at once on a source's rows.

## SQL Server with Microsoft Entra ID

An Azure SQL Database, an Azure SQL Managed Instance or a SQL Server joined to Azure Arc can be signed in to with Microsoft Entra ID, in the public Azure cloud. The binding's `signIn` is one of:

| `signIn` | Its settings | Its one secret (`password`) |
| --- | --- | --- |
| `{ "kind": "sql-login", "user": … }` | The SQL login. | Its password. |
| `{ "kind": "entra-secret", "tenantId": …, "clientId": … }` | The app registration's directory (tenant) ID, or the tenant's domain, and its application (client) ID. | A client secret's value. |
| `{ "kind": "entra-certificate", "tenantId": …, "clientId": … }` | As above. `thumbprint` (SHA-256) and `notAfter` are read from the certificate and listed with the binding. | The certificate and its private key, as PEM text, at most 16 KB. A key with a password and a `.pfx` file are refused with the `openssl` line that converts them: `openssl pkcs12 -in app.pfx -out app.pem -nodes`. |
| `{ "kind": "azure-identity", "clientId": … }` | The worker's own Azure identity; `clientId` names a user-assigned one. Only on a source reached by workers only: the instance never signs in as its own identity. | None. |

- **The secret stays on the instance.** For a service principal, Volvel asks Entra for a token and gives a worker the token only, never the secret or the certificate. Each serve is audited as `data_source.served`, with how it signs in and never the token. The secret is dropped when the sign-in's kind, its tenant or its client changes, as a password is when the host changes.
- **The worker's Azure identity** needs a worker of your own running in Azure: an Azure VM with a managed identity, AKS with workload identity, or Container Apps. A managed worker answers "…which needs a worker of your own running in Azure. Managed workers have none."
- **The database must know the principal.** An administrator runs `CREATE USER [<app or identity name>] FROM EXTERNAL PROVIDER` in the database, then `ALTER ROLE db_datareader ADD MEMBER [<name>]`.

What **Test** says for each fault:

| Fault | What is said |
| --- | --- |
| No such tenant | "Microsoft Entra ID has no tenant by the tenant ID of the data source "…". Check the tenant (directory) ID on the app registration's overview." |
| No such app in the tenant | "The tenant of the data source "…" has no app with its client ID. …" |
| A wrong client secret | "Microsoft Entra ID refused the client secret of the data source "…": it is not one of the app's secrets. Copy the secret's value, not its ID, and change the source." |
| An expired client secret | "The client secret of the data source "…" has expired. Make a new one under the app registration's Certificates & secrets, and change the source to give it." |
| A certificate not uploaded to the app | "Microsoft Entra ID does not take the certificate of the data source "…": …" |
| A certificate that ran out | "The certificate of the data source "…" ran out on <date>. …" |
| The principal has no user in the database | "The database of the data source "…" refused the sign-in: it has no user for its app (the app registration's name), or the database is not there. An administrator runs CREATE USER [<name>] FROM EXTERNAL PROVIDER in it, then ALTER ROLE db_datareader ADD MEMBER [<name>]." |
| Entra cannot be reached | "Microsoft Entra ID's token service (login.microsoftonline.com) could not be reached from the instance, …" An operator allows `login.microsoftonline.com` on port 443. |
| No Azure identity on the worker's host | "The data source "…" signs in with the worker's Azure identity, and none is available on this worker's host. …" |

## Network and time limits

| Rule | Value |
| --- | --- |
| Connections held per source | 4 |
| Time to open a connection | 5 seconds |
| An idle connection is closed after | 30 seconds |
| One statement may run | 15 seconds, not settable. A slower one says "The data source "<path>" took too long to answer." |
| Session time zone | UTC |
| Certificate | Checked when **Encrypt the connection** is **Yes**. There is no way to trust a private authority: choose **No**. A server that has no SSL at all fails with 'The data source "…" does not accept encrypted connections. Turn Encrypt off for it, or turn SSL on at the server.' |
| Addresses | Loopback, private, link-local, shared and reserved addresses are refused unless the operator lists them in `EGRESS_ALLOW`. A script's own network access is held separately, by the worker host. |
| Read by a worker | An extract model's rows are read by a worker of the source's pool, not by the instance: the pool its connection here names, else its declaration's `worker:`, else the default pool. A deploy says when a workspace's connection names another pool than the declaration, and warns when no worker of that pool has ever connected. It is given the source's password for that one read. **User**'s hint says to bind a user that may only read (`select`). On the worker host, a private address is reached only inside the operator's `WORKER_SOURCE_ALLOW`, and only by a worker of the pool that reads it. |

A source's health is tested about every 10 minutes while it is connected, with a 5-second wait. A source that is down is said with the same words wherever it is read: "The data source "<path>" could not be reached. Check its address." (502), "…refused the user name or password.", "…has no database by that name.", "…does not let its user do that." and, with no password stored, "No password is set for the data source "<path>". Change it and type the password."

## Permissions

| Action | Needs |
| --- | --- |
| See the list, open a source's page, browse its tables | `data_source:read` |
| **Test** | `data_source:read`. The list disables **Test** without `data_source:write`; a source's own page offers it. |
| **Connect**, **Connect database**, **Change**, **Remove from here**, add, change and delete a source's rows | `data_source:write` |
| **Declare source**, **Edit**, and deploy a declaration | `resource:write` |
| Put a source's table on a dashboard or an app page | `data_source:read` for the person who saves the page. Whoever looks at the page needs `data:read`. A repository deploy is not asked. |

`workspace_admin` holds `data_source:*`. `developer` and `viewer` read only. See [SQL and data source permissions](../../../../administer/reference/queries/sql-and-source-permissions). Connecting, changing, removing and testing a source are written to the audit log as `data_source.bound`, `data_source.rebound`, `data_source.unbound` and `data_source.checked`, with where it points and never the password. Asking a worker to read a source's tables for the model editor is written as `data_source.described`, and a preview of an extract's rows as `data_source.sampled`, with the source and the task, never the rows. Each time a worker is given a source to read it, for an extract or for any read of a source reached by workers only, the log says `data_source.served`, with the source, the task and what it read, its model or, for a script's read, its run and script, and the worker, and never the password, the host or the user. Changes to a source's rows are not written to the audit log: the rows are the database's, not Volvel's.

The address and the password of a source are not part of the code. They are copied when a workspace is cloned.

## Related

- [Connect a Postgres database as a data source](../../../how-to/queries/connect-a-data-source)
- [Connect a MySQL or SQL Server database as a data source](../../../how-to/queries/connect-a-mysql-or-sql-server-database)
- [Read a source only your own workers reach](../../../how-to/queries/read-a-source-only-workers-reach)
- [Data source kinds and types](../../queries/data-source-kinds-and-types) and [Data source schema history](../../queries/data-source-schema-history)
- [Data source rows](../../queries/data-source-rows)
- [Dashboards](dashboards) and [Building a dashboard](dashboard-builder): a source's table in **Where it reads from**.
- [Data as code](../../../../develop/reference/queries/data-as-code): `defineDataSource`.
