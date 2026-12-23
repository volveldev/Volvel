---
title: Requirements for an instance
description: "The versions, memory, rights and network an instance needs: Postgres, the object store, the machine and the container."
subjects: [install, database]
---

What an instance needs from the machine and the services around it.

## The machine and the image

| Need | Value |
| --- | --- |
| Memory to start | 2 GB for a machine that runs the control plane and scripts together. |
| Disk for the control plane | None. It keeps no state on disk. |
| Image | Built on `node:26-slim`. `volvel/volvel:<version>` on Docker Hub from 0.6.0, or build it ([Build the image from source](../../how-to/running/build-the-image)). |
| Docker | Docker with Compose, for the Compose file. |
| Capabilities, control plane | `CAP_SETUID` and `CAP_SETGID` (Docker gives them by default), so that workers it starts can run as a user of their own. Without them it starts on plain Node and says so. |
| Capabilities, worker host | `SETUID`, `SETGID`, `CHOWN`, `DAC_OVERRIDE`, `KILL`, `NET_ADMIN` (the firewall is written with nftables, which the image carries), running as root (`user: "0:0"`) with `cap_drop: [ALL]`. The Compose file gives them. An older Compose file without `CHOWN`, `DAC_OVERRIDE` and `KILL` starts no worker. |
| User | The image starts as root. The control plane becomes `node` before it starts. Only the worker host stays root. Where the platform refuses an image whose user is root (Kubernetes `runAsNonRoot`), run the control plane as user `1000`: it then has nothing to drop. The worker host needs root. A standalone worker's own image, `volvel/worker`, starts as root, reads its credential, and then runs as `node`, uid 10001. To do this, it needs the capabilities `SETUID` and `SETGID`. It also needs `DAC_OVERRIDE` when root does not own the credential's file. Docker gives all three by default. The image does not name a user, so Kubernetes `runAsNonRoot` refuses it. With `runAsUser: 10001`, it starts, but it warns that its scripts can read the credential's file. In that case, give it the credential with `--token-stdin`. |
| Port | 8080 inside the container. `VOLVEL_BIND` (default `127.0.0.1:8080`) says where it is published. |

## Postgres

| Need | Value |
| --- | --- |
| Version | 16 or later. CI runs 16 and 18, and the release rehearsal runs 18. The bundled service is `postgres:18`. |
| The user | Owns the database and has `CREATEROLE`. It need not be a superuser. |
| Encoding | The database and the client encoding are UTF-8. |
| Time zone | Any. The instance sets UTC on each connection that reads or writes your data, so a day is a day in UTC. |
| Extensions | `pg_trgm` is optional: where it is not available, error search of runs works without its index. |
| Connections | `DATABASE_POOL_SIZE + DATA_POOL_SIZE + 3` for each replica, 1 more while it clones a workspace, 1 more for each export of a tenant, and more for each dedicated database and data source. Under the server's `max_connections`. |
| Not supported | A transaction pooler between the instance and Postgres. |

## The object store

An S3-compatible store with one bucket (`S3_BUCKET`).

| Request | When | Right on Amazon S3 |
| --- | --- | --- |
| `HeadBucket` | At start, and in every readiness check. Any answer other than success or 404 stops the instance at start. | `s3:ListBucket`, on the bucket |
| `CreateBucket` | Only when `HeadBucket` answers 404 at start. | `s3:CreateBucket`, on the bucket. Not needed when the bucket exists. |
| `GetObject` | To read files, bundles, payloads and archived audit months. | `s3:GetObject`, on the objects |
| `PutObject` | To write them. | `s3:PutObject`, on the objects |
| `DeleteObject` | To delete them. | `s3:DeleteObject`, on the objects |

Amazon S3 has no right with the name `HeadBucket`. The instance does not list the files in the bucket, but it needs `s3:ListBucket` for the check. Without that right, Amazon also answers 403 and not 404 for a file that does not exist. [Use your own object store](../../how-to/running/use-your-own-object-store) has a policy to copy.

The bucket needs no bucket policy, versioning or lifecycle rule. Volvel gives up on a store that is silent for 60 seconds, and tries up to three times. To connect, it waits 5 seconds. A large file on a slow line is not cut off.

## What it does not need

An internet connection, once the images are on the machine. An instance asks for no license, makes no update check and sends no telemetry. See [What an instance reaches](../../explanation/running/egress-and-offline).

Related: [Install an instance with Compose](../../how-to/running/install-with-compose), [Settings](../settings).

## Browsers

The console, the portal and apps are supported in current versions of Chrome, Edge, Firefox and Safari, on desktop and on phones.

Only Chromium is tested. Every browser test in the repository runs in Chromium, at desktop, tablet and phone widths. Firefox and Safari are not tested, though the console is built for every browser of the last few years: Chrome and Edge 111, Firefox 114, and Safari 16.4 and later, on Mac and iPhone. A fault seen only in Firefox or Safari is a bug, and is fixed like any other: report it as [Versions, support and license](versions-and-support) says.
