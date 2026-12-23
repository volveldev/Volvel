-- What a run had read of its inputs, by the ID of each input's table (#1335). `input_marks` has the
-- same counts by the names that the inputs had then: after a rename, or when two tables swap their
-- names, a name says nothing sure. Null for a run made before this column, and for one that a
-- replica of the version before made: those are matched by the names that the table had.
alter table model_run add column table_marks jsonb;
