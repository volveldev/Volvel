-- The kind of database a data source's binding was set up for (decision 0023 §1, #587): its
-- settings are checked against that connector's own, and a binding whose definition now declares
-- another kind is not used until it is set up again. Every binding before 0.12 is Postgres.
alter table data_source_binding
  add column connector text not null default 'postgres'
    check (connector in ('postgres', 'mysql', 'sqlserver'));

-- A binding stores its port written out, so nothing reads it with a connector's default. Written
-- without touching `updated_at`: the binding points where it pointed.
update data_source_binding
set config = config || jsonb_build_object('port', 5432)
where not (config ? 'port');
