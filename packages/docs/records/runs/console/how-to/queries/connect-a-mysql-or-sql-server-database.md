# Run log: console/how-to/queries/connect-a-mysql-or-sql-server-database.md

- Instance: http://localhost:8602, a throwaway instance seeded by `examples/fernhill/setup/setup.mjs`, commit `e9f99200` (branch `feat/602-fernhill-sources`), with the dev stack's MySQL (127.0.0.1:33069) and SQL Server (127.0.0.1:14339).
- Signed in as Maya Brooks in Fernhill's Sandbox, headless Chromium through Playwright, 1440 px, light.

## The steps as followed

1. The seed made VetSupply's catalog in MySQL with a user that may only select (`vetsupply.mjs`), and Riverside's lab in SQL Server with a login in `db_datareader` (`lab.mjs`), and bound `vetsupply` in both workspaces with `tls: encrypt` (the dev server signs its own certificate). Its check of each binding passed ("Reached").
2. `e2e/sources-engines.spec.ts`, run on this instance, passed both tests: "a MySQL source is declared, connected with MySQL's fields, tested and read, read-only" and "a SQL Server source is connected with a SQL login, its sign-in chosen, tested and read, read-only". They declare a source of each kind with **Declare source** and **What kind of database it is**, open **Connect**, see the form's first line, fill **Host**, **Port**, **Database**, **User** or **SQL login** and **Password**, set **Check the server's certificate** to **No**, press **Connect <path>** and **Test** (**Reached**), and open a table, whose note says "Volvel reads … sources and does not write to them. Its rows are shown here, not changed."
3. On `vetsupply`'s page, the tables `product` and `price_change` were listed with their rows.
4. `e2e/assistant.spec.ts` "#601: VetSupply's MySQL is set up on a card…" changed the binding of `vetsupply` to the same address with the password typed on the card: "Bound, and the check passed."

## What differed

- Nothing in the steps. Found while building #602: the extract editor offered **Time zone of <column>** only for a PostgreSQL `timestamp`, not for a MySQL `datetime` or a SQL Server `datetime2`. Fixed in the same pull request (the columns' `zone` flag); the page describes the fixed behavior.

## Not run

- The Entra sign-ins (no Azure tenant here), `volvel sources bind` with MySQL flags, a MySQL user refused by host, Windows-only SQL Server.
