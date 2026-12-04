-- A derived table is a custom table that a model builds (decision 0013). `built_by` is the path
-- of that model, or null for a table people and apps write. The four row writes refuse a table
-- that has it. No foreign key, as `resource_id` has none in a dedicated database.
alter table data_table add column if not exists built_by text;
