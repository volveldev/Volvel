---
title: Tenant overview
topic: tenant-overview
description: "A tenant's workspaces at a glance, with what failed and what waits."
moved_from:
  - tenant/overview
---

A tenant's workspaces at a glance, with what failed and what waits.

## Approvals counted for you

Approvals are counted as in a workspace: "waiting for you" are the ones you may decide, and "for someone else" are counted apart. The tenant's approvals queue lists the same ones.

## Figures

The section is **Figures**: how the tenant has done, drawn with the same chart, stat and table widgets as any dashboard. Figures are counted every five minutes and kept for the retention set for figures (90 days unless changed).

- **Status**, at the top: **Healthy**, **Waiting** or **Failing**, with a sentence for each reason, such as runs due with no worker to take them, runs waiting for a free run slot, or half the runs of the last 15 minutes failing. It is read from `/api/v1/tenants/{tenant}/health`.
- **Period**: **Last 24 hours** (by the hour), **7 days** or **30 days** (by the day). The choice is kept in the address (`?figures=7d`), so a reload or a shared link keeps it.
- **Refresh** reads the figures again.

| Widget | What it shows |
| --- | --- |
| **Runs ended** | Script runs that ended in each period, however they ended. |
| **Failed share** | The share of ended runs that did not succeed. |
| **Average wait (s)** and **Longest wait (s)** | How long first attempts waited from when they were due until a worker took them. |
| **Why runs waited** | Times a worker was turned away while a run was due, by reason (fair share, memory, no run slot, workspace limit), and the most runs due at once with no worker, or waiting for a busy worker. |
| **Requests and refusals** | API requests about the tenant, and those refused for any reason. |
| **Each workspace** | Runs ended, failed share, average wait, waits and refusals for each workspace. |

When nothing was counted in the period, the section says "Nothing was counted in this period yet. Figures are counted every five minutes."

It is shown to whoever holds `figures:read` in the tenant: a tenant admin, and any role with `*:read`.
