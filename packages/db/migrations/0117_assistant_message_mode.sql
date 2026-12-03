-- The chat's mode as the person's message was sent (#369). What the model is told of the screen,
-- the day and the mode goes with each of the person's messages, not in the instructions, so the
-- instructions stay the same bytes for a whole conversation and the provider's cache holds. A
-- message keeps the mode it was sent in, so the conversation sent again is the same bytes too.
-- Messages from before this, and the assistant's own, have none.
alter table assistant_message add column mode text check (mode in ('ask_first', 'auto'));
