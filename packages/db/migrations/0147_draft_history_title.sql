-- A draft's history keeps the title the draft had, as the draft has it: none said, "" for a title
-- taken away, or the text. Without it, a draft restored from its history had lost its title.
alter table resource_draft_history add column title text;
