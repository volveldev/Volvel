---
title: Export a tenant
description: "Download everything a tenant has as one file with a passphrase, in the console or with the command line, and know what the file does not carry."
subjects: [export, portability]
---

## Export a tenant

By the end you have a file with everything the tenant has, sealed where it must be, for keeping or for an operator to import elsewhere.

## Before you start

- You hold `export:write` on the tenant.
- A passphrase of at least 12 characters, which you will pass on separately from the file. It is not stored: without it the secrets and members' passwords cannot be read.
- Room for the file. History can make it much larger.
- Fernhill is set up: see [Set up the Fernhill example](../../../start/how-to/example/set-up-the-fernhill-example).

## Steps

:::tabs
::::tab{label="Console"}
:::steps
1. Open **Tenant**, then **Export**.
2. Type a **Passphrase** and type it again in **Passphrase again**. "Use at least 12 characters." and "The two do not match." say what is wrong.
3. Under **Run, flow and event history**, choose **Leave it out** or **Include it**.
4. Press **Export tenant**. The button reads "Exporting…" and the browser downloads `<slug>-<date>.tar`, for example `sso-wave-2026-11-23.tar`.
:::
::::
::::tab{label="Command line"}
```bash
VOLVEL_EXPORT_PASSPHRASE='a passphrase of at least 12 characters' volvel tenant export --tenant fernhill --out fernhill.tar --history
```

When the file is complete, the command prints lines like these. The path, the size and the speed are those of your export:

```text
Exported fernhill to /home/you/fernhill.tar (30.6 MB, 30.6 MB/s).
It includes run, flow and event history.
API keys and worker credentials are never exported. Make new ones where the tenant goes.
The passphrase protects the tenant's secrets in the file. Anyone who has the file can read its rows, files and history.
A tenant's own script or flow can return a value, pass it between steps or write it into a file. The export holds that value as given, in plain text, even if it is a secret. Volvel masks the secret where it shows the value.
Keep the file somewhere safe.
```

Without `--history`, the second line is "Run, flow and event history is not in it. Add --history to include it." For a large tenant, use the command line. The console holds its download in the browser's memory.
::::
:::

## What to do with the file

The passphrase does not encrypt the whole file. It seals only the secrets and the members' passwords. Anyone who has the file can read its rows, files, audit log and history.

This includes what the tenant's own scripts and flows gave back: a value that one returned or passed between steps, and a file that one wrote. If such a value is a secret, the export holds it as plain text. The console masks the secret where it shows the value, but the file is not masked. Keep the file in a place where you control who can open it. See [Export format](../../reference/sso/export-format) for what is in it.

## What it does not carry

"The export was downloaded. API keys and worker credentials are never in an export: make new ones wherever the tenant goes." Also not carried: hostnames, provisioning tokens, operator access grants, sign-ins in progress, and the audit log older than the tenant's retention period. A member who also belongs to another tenant, or runs the instance, is exported without a password.

## The result

A file named `<slug>-<date>.tar` that any tar program lists, with `manifest.json` last. Its `notCarried` says what was left out.

## If it does not work

| You see | Cause and fix |
| --- | --- |
| **Export tenant** is disabled, or does nothing | The passphrase is shorter than 12 characters or the two differ. With nothing typed the button is on, and pressing it does nothing. |
| `Set VOLVEL_EXPORT_PASSPHRASE to the passphrase for the export file.` | The command line reads the passphrase only from that variable. |
| `Could not export <slug>. The request body is not valid.` and `must NOT have fewer than 12 characters` | The command line's passphrase is too short. |
| A red notice after pressing it | The server's reason. A person without `export:write` sees "You can see this tenant's export, not change it. It needs `export:write`." |
| The browser runs out of memory | Use the command line. |
