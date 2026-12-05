---
title: Data
icon: database
description: Tables, the questions asked of them, and where the data lives.
pages:
  - tables
  - derived-table
  - queries
  - data-sources
  - dashboards
  - dashboard-builder
moved_from:
  - data/index
---

Tables, the questions asked of them, and where the data lives.

- [Tables](tables): A table holds rows the workspace owns. Its columns have types, and who may read or write its rows is decided by roles and row policies.
- [Derived tables](derived-table): A table a model builds: its facts, its rows that only the model changes, its schema, the runs that wrote it and its tests.
- [Queries](queries): A saved question over one or more tables, written in SQL by someone allowed to, and answered within what the asker may read.
- [Data sources](data-sources): Databases outside the product that a workspace reads as if their tables were its own.
- [Dashboards](dashboards): One page of numbers, charts and tables over queries, placed on a grid and refreshed on a timer.
- [Building a dashboard](dashboard-builder): The editor for one dashboard: add widgets, place them, and set what each reads, with the filters that narrow them.
