-- Figures for each tenant (#30): how its runs, requests and refusals went, counted as they happen
-- and kept in five-minute buckets. Each replica adds what it counted every minute, so the buckets
-- are the instance's whole. A figure is a name and a number: a name that ends in `.max` keeps the
-- greatest value written, every other adds up. They are counts and times, never rows or payloads,
-- so an operator reads them for every tenant without an access grant (owner, 2026-11-28).
create table figure (
  tenant_id uuid not null references tenant (id) on delete cascade,
  -- Null for what is the tenant's as a whole, such as a request to a tenant-wide route.
  workspace_id uuid references workspace (id) on delete cascade,
  bucket timestamptz not null,
  name text not null check (name ~ '^[a-z_]+(\.[a-z_]+)*$'),
  value double precision not null,
  check (date_trunc('minute', bucket) = bucket and extract(minute from bucket)::int % 5 = 0)
);
comment on table figure is
  'What happened in a tenant, counted per five-minute bucket. A name ending in .max keeps the greatest value; every other adds up.';

-- One row for each tenant, workspace (or none), bucket and name: what replicas add lands on it.
create unique index figure_key_idx on figure
  (tenant_id, coalesce(workspace_id, '00000000-0000-0000-0000-000000000000'::uuid), bucket, name);
-- The instance's figures across tenants, newest first.
create index figure_bucket_idx on figure (bucket, name);

-- How long figures are kept: a tenant's own, or the instance's (RETENTION_FIGURES_DAYS).
alter table tenant_retention add column figures_days integer check (figures_days between 1 and 3650);
