---
title: Restore an instance
description: "Bring back the database, the object store and the keys together, under the same or another database name, and check that the restore is whole."
subjects: [backup]
---

## Restore an instance

By the end an instance runs from a backup: the same tenants, tables, rows and files, signed in with the same passwords. This procedure was run on a fresh Compose stack for this page, and on Fly.io.

## Before you start

- A Postgres dump taken with `--no-owner` and an object store copy from about the same time ([Back up an instance](back-up-an-instance)).
- The `MASTER_KEY` the backup was sealed with. If a rotation happened after the backup, you need both keys.
- `AUTH_SECRET`. A different one works, and signs everyone out ([Change AUTH_SECRET](change-auth-secret)).
- The instance's `.env`. The restore target has the same `COMPOSE_PROFILES`, `POSTGRES_PASSWORD` and `OBJECTSTORE_SECRET`, or whatever your own services use.
- If tenants use dedicated databases, backups of those from the same moment.
- Every replica of the control plane and the worker host stopped, if you restore over a running instance.

## Restore

:::steps
1. Start only the database, so the control plane does not run on an empty one: `docker compose -f deploy/compose/compose.yaml up -d --wait postgres`.
2. Restore the object store into its volume. For the bundled store:

   ```bash
   docker compose -f deploy/compose/compose.yaml create objectstore
   docker run --rm -v <project>_objectstore:/data -v "$PWD":/backup:ro postgres:18 \
     tar xzf /backup/objectstore.tgz -C /data
   ```

3. Make the instance's data role on the new server, then restore the dump into the empty database. The dump's policies and grants name that role (`vxd_` and a number), and a new server does not have it yet:

   ```bash
   for role in $(docker compose -f deploy/compose/compose.yaml exec -T postgres \
       pg_restore -f - < platform.dump | grep -oE 'vxd_[0-9a-f]{20}' | sort -u); do
     docker compose -f deploy/compose/compose.yaml exec -T postgres \
       psql -U platform -d postgres -c "create role $role nologin"
   done
   docker compose -f deploy/compose/compose.yaml exec -T postgres \
     pg_restore -U platform -d platform --no-owner < platform.dump
   ```

   `pg_restore` ends with no error and exit status 0. The role is made without a password and cannot sign in; the instance gives it its password when it starts. If you leave out the loop, the restore still works, but `pg_restore` reports 5 errors about that role and ends with exit status 1, which a script cannot tell from a failed restore. Do not use `--exit-on-error`: it stops at the first of them, and leaves tables that have no policies.
4. Put back the keys. Set `MASTER_KEY` in `.env` to the key the backup was sealed with. If a rotation happened since, set that older key as `MASTER_KEY_SECONDARY` and the current one as `MASTER_KEY`. See [Rotate the master key](rotate-the-master-key). Keep `AUTH_SECRET` as it was.
5. Start everything: `docker compose -f deploy/compose/compose.yaml up -d --wait`. Migrations run on start: a restore is a database of an earlier level, and it moves forward. The log says "row policies now read the signed claim" with the number of tables it made policies for.
6. Check. `GET /api/v1/readyz` answers 200. Open **Instance**, then **Health**: the database and the object store answer, and **Master key** lists no value that opened with neither key. Open a tenant that holds a file and read the file: that shows the two backups agree. Add a row to a table: that shows the policies are back.
:::

## On Fly.io

The same restore, of the database and the files together into a clean bucket, as it was run on Fly on 28 November 2026 with Fly Postgres apps and Tigris buckets. The instance held two tenants, a database of 25 MB and 418 files of 216 MB.

| Step | Time |
| --- | --- |
| Dump the database (a 1.1 MB dump) | 2 s |
| Copy the dump off the database's machine | 2 s |
| Copy the bucket off Fly, 216 MB | 10 s |
| Copy the files into a new, empty bucket | 14 s |
| Make the user, the database and the data role, and put the dump on the new server | 6 s |
| `pg_restore` | 3 s |
| The new app, from its start to answering | 5 s on a restart. Its first start spent 54 s on its first connection to the new database |

The backup took 14 seconds and the restore under two minutes, not counting the minute it takes Fly to make a Postgres app and a bucket. Copying the files is the part that grows: it took about 15 seconds for each 200 MB from a machine on a home connection.

:::steps
1. Dump on the database's machine, where `pg_dump` matches the server: `fly ssh console -a <db app>`, then `pg_dump -Fc --no-owner -h localhost -p 5433 -U postgres -d <database> -f /data/platform.dump` with `PGPASSWORD=$OPERATOR_PASSWORD`. Copy it off with `fly ssh sftp get /data/platform.dump`. The dump needs room on the volume: a tenth to a fifth of the database's size.
2. Copy the bucket, close to the time of the dump, with any S3 tool. With the AWS command line and the bucket's keys:

   ```bash
   aws s3 sync s3://<bucket> ./bucket --endpoint-url https://fly.storage.tigris.dev
   ```

3. Make a new Postgres app (`fly postgres create`) and on it the instance's user and database, as in [Install on Fly](install-on-fly).
4. Make the data role **as the instance's user**, not as `postgres`. The instance changes that role's password at each start, and Postgres lets a user that may create roles change only the roles it made: a role made by `postgres` stops the instance with "permission denied to alter role". Find its name in the dump (`pg_restore -f - platform.dump | grep -oE 'vxd_[0-9a-f]{20}' | sort -u`), then:

   ```bash
   fly ssh console -a <new db app> -C "bash -c 'PGPASSWORD=<user password> psql -h localhost -p 5433 -U volvel -d volvel -c \"create role <vxd_ role> nologin\"'"
   ```

5. Put the dump on the new server (`fly ssh sftp shell`, then `put platform.dump /data/platform.dump`) and restore it: `pg_restore --no-owner --role=volvel -h localhost -p 5433 -U postgres -d volvel /data/platform.dump`, with `PGPASSWORD=$OPERATOR_PASSWORD`. It ends with exit status 0.
6. Make a new, empty bucket (`fly storage create -n <new bucket> -a <new app>`) and copy the files into it: `aws s3 sync ./bucket s3://<new bucket> --endpoint-url https://fly.storage.tigris.dev` with the new bucket's keys.
7. Give the new app the same `MASTER_KEY` and `AUTH_SECRET`, the new bucket's settings under the `S3_` names, a `DATABASE_URL` that names the restored database, and its own `PUBLIC_URL`. `fly secrets import --stage` reads `NAME=value` lines from a file: keep that file readable by you alone and delete it after. Leave out the bootstrap secrets: the operators in the backup sign in as before.
8. Deploy the same image, or a newer one. Check as in step 6 of the restore above.
:::

In the run for this page, the restored instance answered ready with both the database and the bucket; the operator and a tenant's member signed in with the passwords from before; **Master key** listed no value that would not open; every one of the 400 files a table's rows named was read back through the instance, byte for byte the same as the backup; and a new row was written.

A restore started beside the instance it was taken from fires the same schedules and takes the queued runs that were in the dump. Stop one of the two, or start the restore with `MANAGED_WORKERS=false` and its triggers stopped ([Stop triggers and clear a backlog](stop-triggers-and-clear-a-backlog)), unless both are meant to act.

## The result

The instance runs from the backup. The data role's password is made again from the secret kept in the database as each replica starts, so tenants' tables answer without a step of yours. In the run for this page, the restored stack listed the tenant, read its three rows, returned the file's 28 bytes and accepted a new row, and the earlier password still signed in.

The restored database may carry a different name. The data role's name comes from the database name, and the instance gives its policies to whichever role it now uses.

## If it does not work

- **The instance stops at start and the log says "permission denied to alter role".** The data role was made by another user, such as `postgres`. Give it to the instance's user: `grant <vxd_ role> to <app user> with admin option`, as a superuser, and start the instance again.
- **The instance stops at start and the log says "Unsupported state or unable to authenticate data".** `MASTER_KEY` is not the key the backup was sealed with. The instance cannot open the data role's seed.
- **"The database is at migration N but this build only knows migrations up to M."** An older image was started on a newer database. Start the newer image.
- **A tenant's tables answer 403 or are empty.** The policies were not made. Restart the control plane and check its log for "row policies now read the signed claim".
- **A file is asked for and is missing.** The store copy is older than the database. Restore a store copy from closer to the dump.
- **A dedicated database answers 503.** It was not restored, or its address is out of date. See [Give a tenant a database of its own](give-a-tenant-its-own-database).
- **Rate limit counts start again from zero after a crash.** The table that holds them is not written to Postgres's log, so a crash empties it. A restore from a dump brings back what the dump held.

Related: [Upgrade Postgres to a newer major version](upgrade-postgres), [Settings](../../reference/settings).
