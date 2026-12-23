---
title: How an instance is configured
description: "Where the settings are read from, which groups there are, which variables the Compose file passes, and the ones that belong to Compose or to workers alone."
subjects: [install]
---

An instance is set by environment variables and nothing else. It reads them once, when it starts, and lists every problem at once, then exits with 1. The full list of variables, with defaults, is the generated [Settings reference](../settings): it is written from the same table the instance reads its settings by, so it cannot drift.

## Required

`PUBLIC_URL`, `DATABASE_URL`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `AUTH_SECRET` (at least 32 characters) and `MASTER_KEY` (32 bytes, base64). With `MANAGED_WORKERS=host`, `WORKER_HOST_TOKEN` (at least 32 characters) too. The Compose file requires it, because Compose defaults to `host`.

## Groups

The Settings reference has a section for each group.

| Group | What is in it |
| --- | --- |
| Address | `PUBLIC_URL`, `HOST` (0.0.0.0), `PORT` (8080), `LOG_LEVEL` (`info`), `DOCS_URL`. |
| Database | The connection and pool sizes, and the statement timeouts. |
| Files | The object store's address, bucket, keys, region and path style. |
| Secrets | `MASTER_KEY_SECONDARY` and `METRICS_TOKEN`. |
| First start | `BOOTSTRAP_ADMIN_EMAIL` and `BOOTSTRAP_ADMIN_PASSWORD`, set together; the password is at least 12 characters. |
| Apps | `APPS_URL`, optional (a different host from `PUBLIC_URL`). |
| Workers | `MANAGED_WORKERS`, `WORKER_HOST_TOKEN`, `MANAGED_WORKER_USER`, `MANAGED_WORKER_UID`, `MANAGED_WORKER_GID`, `MANAGED_WORKER_USERS`, `MANAGED_WORKERS_MAX`, `RUN_SLOTS`, `RUN_MEMORY_FLOOR_MB`. |
| Limits | `SCHEDULE_BACKLOG_LIMIT` (200), `TRIGGERS_PAUSED`, `ASSISTANT_OFF` (the instance's kill switch: `true` turns the assistant off for every tenant, whatever their settings say; to turn it off for one tenant, use **Tenant powers** in the console), and the limits on tenant exports: `EXPORTS_AT_ONCE` (3), `EXPORTS_PER_TENANT` (1), `EXPORT_STALL_SECONDS` (60) and `EXPORT_MAX_MINUTES` (30; 0 is no limit). See [Move a tenant](../../how-to/instance/moving-a-tenant). |
| Mail | `SMTP_URL` and `MAIL_FROM` together, and `MAIL_CAPTURE_DIR`. |
| Assistant | `ASSISTANT_MAX_STEPS` (20) and `ASSISTANT_TURN_SECONDS` (300), the most provider calls and seconds one reply may take; `ASSISTANT_AUTO_STEPS` (25), the most provider calls the assistant makes by itself on one task in Auto; `ASSISTANT_TRIM_AT` (40000), about how many tokens of tool results are sent back to the provider before the oldest are sent as a one-line note (what the chat keeps and shows is not changed); and `ASSISTANT_SCRIPTS_DIR`, for tests only: the assistant plays scripts from that folder in place of a provider. |
| Retention | The six `RETENTION_` settings: [Retention](retention). |
| Telemetry | The `OTEL_` settings and `METRICS_WORKSPACE_LABELS`. |
| Network | `TRUSTED_PROXIES` (default `1`), `EGRESS_ALLOW` and `CONTENT_SECURITY_POLICY` (default `enforce`). The hosts of the assistant's providers: see [The assistant's provider hosts](#the-assistants-provider-hosts). The headers the console sends: see [The console's security headers](#the-consoles-security-headers). |
| Files of the image | `CONSOLE_DIR` and `SCREENS_DIR`. The image sets both. |
| Worker host | `VOLVEL_URL`, `VOLVEL_WORKER_TOKEN`, `WORKER_EGRESS_ALLOW` and `WORKER_SOURCE_ALLOW`. |

## The assistant's provider hosts

The control plane calls the assistant's provider for a tenant that chose it, with that tenant's own API key: `api.anthropic.com` for Anthropic, `api.openai.com` for OpenAI and `generativelanguage.googleapis.com` for Google Gemini. These three hosts are fixed. The calls go through the same egress guard as webhooks and connectors, and a tenant can reach no other host this way. A tenant that has chosen no provider calls none. A tenant admin who tests a key sends it to its own provider, to check it. No conversation is sent while the assistant is off for the tenant, or for every tenant while `ASSISTANT_OFF` is `true`. A provider's key or base address set in the instance's environment (such as `ANTHROPIC_API_KEY`) is never read: the key is the tenant's.

## The console's security headers

A content security policy is a header that tells the browser what a page can load and run. Each page of the console has one:

| Directive | What it allows |
| --- | --- |
| `script-src 'self' 'nonce-…'` | The console's own script files, and the inline scripts of that page. Each answer has a new nonce, a random value. No `eval`. |
| `style-src 'self' 'unsafe-inline'` | The console's stylesheet, and the styles that the console's code sets as it draws a page. |
| `img-src 'self' data: blob: https:` | Pictures from the instance, pictures that the console makes, and pictures at an https address, such as a picture in a doc. |
| `connect-src 'self'`, `worker-src 'self'`, `font-src 'self' data:` | Requests, background workers and fonts from the instance only. |
| `frame-src` | The instance's own addresses: `PUBLIC_URL` and `APPS_URL`. |
| `frame-ancestors 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'` | No other site can show the console in a frame. No plugins. No `<base>` element. Forms go to the instance only. |

`CONTENT_SECURITY_POLICY` sets what the browser does when a page breaks the policy:

- With `enforce` (the default), the browser refuses what breaks the policy.
- With `report-only`, the browser reports what breaks the rules for scripts, styles, pictures and requests, and does not refuse it. The browser refuses what breaks the rules for frames, plugins and `<base>` in both modes.

In both modes, the browser sends a report to `/api/v1/instance/policy-reports`. The instance writes each report to its log at the level `warn`, with the message "a page of the console broke its content security policy". The log entry has the page's address without its query, the directive, and what the policy refused. The instance reads at most 16 KB of each report. It logs at most 30 reports a minute from one address, and at most 300 a minute in total.

If a page of the console does not work and the log entries for it name the policy, set `CONTENT_SECURITY_POLICY=report-only` and restart the instance. Then report the problem to Volvel, with the log entries.

Each answer of the instance also has these headers, unless its route sets its own:

- `X-Content-Type-Options: nosniff`.
- `Referrer-Policy: strict-origin-when-cross-origin`.
- `Strict-Transport-Security: max-age=31536000`, on the instance's own addresses, when `PUBLIC_URL` starts with `https:`.

The pages of the console and of the documentation also have `Cross-Origin-Opener-Policy: same-origin`. Apps send their own headers, as before.

## What the Compose file passes

`deploy/compose/compose.yaml` passes every variable of the table to the control plane except `HOST`, `PORT`, `MAIL_CAPTURE_DIR`, `ASSISTANT_SCRIPTS_DIR`, `CONSOLE_DIR` and `SCREENS_DIR`. `deploy/compose/compose.captured-mail.yaml`, a second file for a trial, sets `MAIL_CAPTURE_DIR` (see [Set up mail](../../how-to/running/set-up-mail)). A variable you leave out of `.env` is passed as an empty string, which the control plane reads as not set. The worker host reads an empty value as not set too, and Compose gives `MANAGED_WORKER_UID`, `MANAGED_WORKER_GID` and `MANAGED_WORKER_USERS` their defaults, `10001`, `10001` and `256`.

`deploy/fly/fly.toml` sets `HOST = "::"`.

## Settings of the Compose files alone

These are read by Compose, not by the instance.

| Variable | What it does |
| --- | --- |
| `COMPOSE_PROFILES` | `postgres,objectstore` in `.env.example`. Without it neither bundled service starts. Take one out when you give your own. |
| `POSTGRES_PASSWORD` | The bundled Postgres's password. |
| `OBJECTSTORE_SECRET` | The bundled object store's secret. |
| `VOLVEL_BIND` | Where the control plane is published on the host. Default `127.0.0.1:8080`. |
| `VOLVEL_IMAGE` | The image to run. Without it, Compose builds `volvel/volvel:local`. |

`deploy/worker/compose.yaml` runs the image `volvel/worker`, and reads `VOLVEL_URL` (required), `VOLVEL_VERSION` (the image's tag; the Compose file's own release when empty), `VOLVEL_WORKER_CONCURRENCY`, `VOLVEL_WORKER_IDLE_EXIT`, and the token from the file `./worker-token`.

## The standalone worker and the worker host

The standalone worker (the program of the image `volvel/worker`) takes `--url`, `--token`, `--token-stdin`, `--token-file <path>`, `--concurrency` (4, or `VOLVEL_WORKER_CONCURRENCY`) and `--idle-exit` (`VOLVEL_WORKER_IDLE_EXIT`).

The worker host (`volvel-worker-host`) takes `--url`, `--run-slots`, `--memory-floor` and `--max-workers`, each also a variable, and reads `WORKER_HOST_TOKEN`, `MANAGED_WORKER_UID`, `MANAGED_WORKER_GID`, `MANAGED_WORKER_USERS`, `MANAGED_WORKERS_MAX`, `WORKER_EGRESS_ALLOW`, `WORKER_SOURCE_ALLOW` and `VOLVEL_CONFINE` (where `volvel-confine` is, `/usr/local/bin/volvel-confine` by default).

## Where the settings are checked

`node dist/main.js check-config` reads the settings and says what is wrong with them, and opens nothing. See [Commands](commands).

Related: [Settings](../settings), [Metrics](../metrics).
