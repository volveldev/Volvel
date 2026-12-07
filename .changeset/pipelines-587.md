---
"@volvel/sdk": minor
---

### For tenant developers

- **A data source says which database it is.** A data source's `connector` takes `postgres`,
  `mysql` or `sqlserver` (`connector: mysql` in its YAML file, or
  `defineDataSource({ connector: "mysql", … })`, which still means `postgres` when it is left
  out). Any other value is refused by `volvel build` and the deploy, naming the three. The
  console's editor of a data source has **What kind of database it is**.
- **Each kind is connected with its own settings.** Under **Data sources**, a MySQL source has no
  schema (its database is the schema) and is always encrypted, with a choice to check the server's
  certificate; a SQL Server source signs in with a SQL login, takes a schema (`dbo` when empty) and
  the instance's port, never an instance name. The port left empty is the kind's own: 5432, 3306
  or 1433. The API (`PUT …/data-source-bindings/<path>`) checks the settings against the kind and
  says which one in `connector`.
- **A source whose kind changes is set up again.** When a source's definition is deployed as
  another kind of database than it was connected for, its connection is not used until it is set
  up again, and the list says so. A dev workspace deploys it with a warning; a promotion, or a
  deploy to production, to a workspace that connected it as another kind is refused in words.
  A stored password is dropped when the kind changes, as when the host does.
- **Refusals name the choices.** A setting that must be one of a few values now says which, such
  as `must be one of "postgres", "mysql", "sqlserver"`.
