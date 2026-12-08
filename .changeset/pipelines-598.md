---
"@volvel/sdk": minor
---

### For tenant developers

- **SQL Server's sign-in is chosen in the console.** Connecting or changing a SQL Server source
  now asks **Sign in with**: a SQL login, a Microsoft Entra service principal with a client secret
  or with a certificate, or, on a source only workers reach, the worker's own Azure identity. Each
  shows its own fields: the directory (tenant) ID and application (client) ID, checked as you
  save; the client secret; the certificate, chosen as a PEM file and then listed by its
  thumbprint and end date. Nothing is set through the API alone any more.
- **One form binds a source everywhere.** Data sources' **Connect database**, a row's **Connect**,
  **Change** and **Set up again**, and the extract editor's source that is not set up yet use the
  same fields for each kind of database. The extract editor connects the source in place, and the
  pipeline graph's "not set up" link opens the Connect form with the source in.
- **MySQL and SQL Server say they are read.** Their form starts with "Volvel reads MySQL sources
  and does not write to them", the definition editor says the same, and a script's choice of
  sources marks them read-only.
- **A change that drops the stored password says so first.** Changing the host, port, user, way
  of signing in, Entra tenant or app, or turning the certificate check off shows, before saving,
  what changed and what to type again.
- **A stored secret says who set it, and when.** In **Change**, a source's stored password or
  client secret shows "Stored · set … by …" with **Replace**, as every other stored secret does,
  and a stored certificate adds who set it to its thumbprint and end date. The list's
  **Password** column is now **Secret**, and names what is stored: a password, a client secret,
  a certificate, or none needed for the worker's Azure identity.
