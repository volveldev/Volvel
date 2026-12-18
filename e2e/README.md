# Browser tests

`exit-criterion.spec.ts` walks the exit criterion of phase 7 in a browser, against an instance that is already running. It needs the instance, Postgres, an object store and Keycloak, all reachable at `localhost`, and `git` on the machine that runs the test.

```
pnpm stack:up
docker compose -f deploy/compose/compose.dev.yaml --profile sso up -d --wait keycloak
pnpm build && pnpm start          # or the image, as CI runs it: see .github/workflows/ci.yml
pnpm exec playwright install chromium
pnpm e2e
```

The instance must start managed workers for every tenant, as CI's does: set `MANAGED_WORKER_USER=same`, as `.env.example` does. Without it, the tenant the test makes, whose code is written by a member and not by the operator, gets no worker, and its flows wait forever. `approval-mail.spec.ts` runs only when the instance keeps its mail in a folder (`MAIL_CAPTURE_DIR`) and `E2E_MAIL_DIR` names the same folder. Where the instance keeps its mail, it does not hand back an end user's invitation: `exit-criterion.spec.ts` and `phase-26.spec.ts` then read the link from the mail, and need `E2E_MAIL_DIR` too.

`E2E_URL` says where the instance is (default `http://localhost:8080`), and `E2E_ADMIN_EMAIL` and `E2E_ADMIN_PASSWORD` who its first operator is. The test makes a tenant of its own each time, and replaces the instance's own identity providers with one on the Keycloak of the development stack. Run it against an instance kept for testing.

## The development stack

`pnpm stack:up` starts Postgres (`127.0.0.1:54329`) and the object store (`127.0.0.1:8333`). Keycloak (`127.0.0.1:8180`) is the profile `sso`. MySQL 8.4 (`127.0.0.1:33069`, `root` / `volvel-dev`) and SQL Server 2022 (`127.0.0.1:14339`, `sa` / `Volvel-dev-1`), the data sources the pipelines read besides Postgres, are the profile `sources`, started only when needed: SQL Server wants 2 GB of memory, MySQL about 500 MB.

```
docker compose -f deploy/compose/compose.dev.yaml --profile sources up -d --wait mysql mssql
```

SQL Server is the Developer edition, free for development and testing and not for production; the compose file accepts its licence (`ACCEPT_EULA=Y`). A spec that reads them takes their addresses from `E2E_MYSQL_URL` and `E2E_MSSQL_URL`, beside `E2E_SOURCE_URL` (a Postgres source), and CI starts them only in a group with such a spec. Unit tests make throwaway databases in them with `createTestMysql` and `createTestMssql` (`@volvel/db/testing-sources`), at `TEST_MYSQL_URL` and `TEST_MSSQL_URL` or else the ports above, and skip when the engine does not answer.

## Pictures and accessibility

`redesign.spec.ts` and `tenant-apps.spec.ts` compare each screen with its reviewed picture in `e2e/snapshots/`, and check it with axe (serious and critical problems fail; colour contrast is checked against the tokens by `packages/ui`'s own test). Times, IDs, values set in mono and anything marked `data-volatile` are masked. A change that is meant makes new pictures:

```
pnpm e2e redesign tenant-apps --update-snapshots
```

Look at the new pictures before committing them: the commit that changes how something looks carries its pictures. Screens that list what the whole instance holds (tenants, audit, workers, API keys) are checked for fit and axe, not compared.

## Running it fast

`pnpm e2e` is `e2e/run.mjs`: two runs of Playwright, the projects that can run beside each other and then `alone`, each given what follows the command (a file, `--grep`, `--only-changed`), because Playwright runs a project's dependencies and the setup in full. The suite runs in projects (`playwright.config.ts`), beside each other on `E2E_WORKERS` workers (default 4; `E2E_WORKERS=1` runs it as one line):

| Project | Specs | How they run |
|---|---|---|
| `setup` | `auth.setup.ts` | Signs in the operator and Fernhill's Maya, Rowan, Devi, Amara and Jess once, into `e2e/.auth/<who>.json` (not in git) |
| `parallel` | everything that makes a tenant of its own | files side by side, the tests of one file in order |
| `fernhill` (and `fernhill-copies`, which makes the copies) | the specs `scripts/browser-groups.mjs` lists in `FERNHILL` (`phase-22` to `phase-28*`, `approvals-mine`, the `flow-*` specs that walk it, `screenshots`): they need the seed | a worker to a copy of Fernhill, the files one after the other on each; each writes only names of its own into the Sandbox. With `E2E_FERNHILL_TENANT` (as CI runs), all of them on that one tenant, on one worker, beside `parallel` |
| `alone` | `exit-criterion`, `redesign`, `favicon`, `polish-behaviour`: they change the whole instance (identity providers, branding, the logo) or what the operator keeps | one worker; on a second instance at the same time as the rest when `E2E_ALONE_URL` names one, else in a second go (`run.mjs`) once the rest is done, whether or not it passed |

**A second instance for `alone`.** Start another throwaway instance with its own database, the same operator (`E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD`) and `MANAGED_WORKER_USER=same`, on port 8090 (Keycloak's test realm sends sign-ins back to 8080 and 8090 only), and give it as `E2E_ALONE_URL=http://localhost:8090`, with `E2E_ALONE_SOURCE_URL` its own database, and `E2E_ALONE_MAIL_DIR` its own mail folder when it keeps its mail in one. `alone` then runs there beside the rest, and the whole run takes as long as its longer half. It needs no Fernhill.

**What a failing test leaves.** `pnpm e2e` writes each go's traces, pictures and error context into a folder of its own, `e2e-results/main` and `e2e-results/alone` (`outputs.mjs`): Playwright empties its output folder when a go starts, so one shared folder kept only the second go's. A failed test keeps its trace, its retry's too (`pnpm exec playwright show-trace e2e-results/main/<test>/trace.zip`). In CI, a group uploads the folder as the artifact `browser-test-results-<group>`, found at the foot of the run's page.

A spec that is not about signing in does not use the form. `as.ts` gives a person already signed in: `asPerson(browser, "maya")` is a new context with their saved session, `signInAs(page, "operator")` puts it into a page a spec made itself, and `ownMember(...)` makes a member of a tenant for a spec that changes what a member keeps (a pane's width, a shortcut setting), so it never changes the operator's, which the specs beside it are signed in as. Keep the form where a spec tests it, and for members a spec makes itself. Each worker sends an address of its own (`X-Forwarded-For`, set in `test.ts`), so the instance's limit of twenty sign-ins a minute is not shared, and `sign-in.ts` waits the `Retry-After` it is given.

Write a new spec so that it can run beside the others: its own stamped tenant or its own names, nothing it changes that another spec reads, and its own member for anything the signed-in person keeps. If it cannot (it changes the instance), add it to `ALONE` in `scripts/browser-groups.mjs`; if it walks Fernhill, to `FERNHILL` there (a test fails on a spec that uses `fernhillTenant` and is not listed).

### Which to run

- **While building:** `pnpm e2e:changed`. It runs the specs that import a file changed since `main` (`E2E_BASE=<branch>` for another base). It sees the specs and the helpers they import, not the product's code: a change to a screen needs its area.
- **An area:** `pnpm e2e --grep @builder`. Every test's title carries one or two tags: `@builder`, `@docs`, `@data`, `@access`, `@operate`, `@instance`, `@assistant`, `@pipelines`, `@polish`, and `@fernhill` for the specs that need the seed. A new test takes the tag of its spec.
- **One spec:** `pnpm e2e phase-27`. The `setup` project runs first by itself.
- **The whole suite:** once at the end of a phase, and in CI. `E2E_GROUP=3 E2E_GROUPS=6` runs one of CI's groups (`node scripts/browser-groups.mjs show 6` lists them), and `E2E_SPECS=views.spec.ts,paging.spec.ts` narrows a run to those specs, as a pull request's run does.

Every worker needs memory: a browser, and a managed worker for each tenant its test makes, which the instance holds back when the machine's free memory is low (`RUN_MEMORY_FLOOR_MB`), so runs wait. Four workers want about 6 GB free beside the instance; on a smaller machine lower `E2E_WORKERS`. The browsers count against that floor: by default it is a tenth of the machine's memory, and when it held managed workers back during a run, a new tenant's first run waited past its test's limit (`loop.spec.ts`). Test instances set `RUN_MEMORY_FLOOR_MB=512`, as CI does: the guard stays, below what browsers take.

In CI a failed test is run once more (`retries: 1`; locally there are none), and the tests that passed only on their retry are listed at the end of the run and in the job's summary: they are findings, not passes.
